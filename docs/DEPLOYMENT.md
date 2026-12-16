# Deployment

CCAM supports three production paths:

1. **Docker or Podman Compose on one Linux host** for the complete dashboard, MCP, Nginx, Prometheus, and Grafana stack.
2. **Helm or Kustomize on any conformant Kubernetes cluster**, including EKS, GKE, AKS, OKE, and self-managed clusters.
3. **Terraform against an existing Kubernetes cluster**, using the same validated Helm chart.

The persistence contract is the same everywhere: **one active dashboard writer per SQLite volume**. CCAM does not support HPA, active-active replicas, blue-green, or canary deployments while SQLite is the database. Nginx, Prometheus, Grafana, and MCP can run around the dashboard, but the dashboard itself remains one Recreate-managed writer.

## Production topology

```mermaid
flowchart LR
  USER[Browser] --> TLS[Cloud load balancer or TLS terminator]
  TLS --> EDGE[Nginx, Ingress, or Gateway API]
  EDGE --> APP[CCAM dashboard, exactly 1 replica]
  APP --> PVC[(ReadWriteOnce volume, dashboard.db)]
  MCP[MCP HTTP service] --> APP
  PROM[Prometheus] -->|Bearer-authenticated /api/metrics| APP
  GRAFANA[Grafana] --> PROM
  HOST[Claude Code or Codex host] -->|HTTPS plus hook token, optional| EDGE
```

### Why one writer

SQLite coordinates concurrent operations inside one process well, but CCAM is not designed for multiple independent application processes writing the same database file over a shared filesystem. The supplied chart schema rejects `replicaCount != 1` and `autoscaling.enabled=true`. Kustomize uses `replicas: 1` plus `strategy.type: Recreate`. Upgrades intentionally have a brief application interruption while the old pod exits and the new pod acquires the volume.

Availability comes from:

- retained persistent storage
- consistent SQLite online backups
- CSI snapshots when the cluster supports `VolumeSnapshot`
- atomic Helm upgrades or controlled Kustomize rollouts
- health checks and image rollback
- short recovery time, not simultaneous writers

## Review before deployment

Run the same review CI runs:

```bash
npm run deploy:validate
```

It checks Dockerfiles, Compose profiles, Nginx syntax, Helm lint and schema rejection, every Kustomize overlay and optional component, Terraform formatting/provider validation, production dependency audits, file headers, and the one-writer invariant.

**Findings are advisory.** Every check runs even when an earlier one reports something, and the default invocation always exits `0`, so it never halts a pipeline (strict mode, below, is the only way it exits non-zero). In GitHub Actions each finding becomes a `::warning::` annotation with its detail in a collapsed group, and a result table is appended to the job summary. Dependency advisories from `npm audit --omit=dev` are reported the same way — listed with severity, package, title, and remedy — because many resolve only through a semver-major upgrade and blocking on them stalls unrelated work.

To turn the review into a hard gate for a deliberate release check:

```bash
CCAM_DEPLOY_VALIDATE_STRICT=1 npm run deploy:validate   # exits 1 when findings exist
```

The dependency audit retries malformed registry or transport responses up to three times with bounded backoff; a malformed report is itself reported as a finding rather than passing as clean.

## Secrets

Production deployments use three independent tokens:

| Secret key | Consumer | Purpose |
| --- | --- | --- |
| `dashboard-token` | browser, CLI, Prometheus, MCP sidecar | Protects dashboard REST and WebSocket access |
| `hook-token` | Claude Code/Codex hook handlers | Protects remote `/api/hooks/*` ingestion |
| `mcp-token` | MCP HTTP/SSE clients | Protects `/mcp`, `/sse`, and `/messages` |

The complete Compose stack also needs `grafana-admin-password`.

CCAM consumes these as `DASHBOARD_TOKEN_FILE`,
`DASHBOARD_HOOK_TOKEN_FILE`, `MCP_DASHBOARD_API_TOKEN_FILE`, and
`MCP_HTTP_AUTH_TOKEN_FILE` inside containers and pods.

Create local ignored files for Docker or Podman:

```bash
umask 077
openssl rand -hex 32 > deployments/secrets/dashboard-token
openssl rand -hex 32 > deployments/secrets/hook-token
openssl rand -hex 32 > deployments/secrets/mcp-token
openssl rand -base64 32 > deployments/secrets/grafana-admin-password
```

For Kubernetes, create `agent-monitor-secrets` through External Secrets Operator, your cloud secret controller, SOPS, Sealed Secrets, or a manual bootstrap process. Required keys are `dashboard-token`, `hook-token`, and `mcp-token`. Do not put production tokens in Helm values or Terraform state.

## Docker and Podman

### Dashboard only

```bash
# Docker
docker compose up -d --build

# Podman
podman compose up -d --build
```

The dashboard is published on `127.0.0.1:4820`. Claude, Codex, and Cursor homes are mounted read-only (set host-side `CURSOR_HOME` when Cursor is not at `~/.cursor`). Cursor IDE chat titles come from `state.vscdb` outside that home; to use them in a container, mount Cursor's whole `User/globalStorage` directory read-only (not the single file — the store runs in WAL mode) and point `DASHBOARD_CURSOR_STATE_DB` at `state.vscdb` inside it. SQLite and persisted Settings overrides live in named volumes. The image runs as UID/GID 1000, uses a read-only root filesystem through Compose, drops all Linux capabilities, enables `no-new-privileges`, includes Git/OpenSSH/SQLite CLI, and uses Tini as PID 1.

### Complete stack

```bash
npm run docker:full:up
npm run monitoring:verify
```

Services:

| Service | Host endpoint | Default exposure |
| --- | --- | --- |
| Dashboard | `127.0.0.1:4820` | loopback |
| MCP HTTP/SSE | `127.0.0.1:8819` | loopback, bearer token required |
| Nginx edge | `127.0.0.1:8080` | loopback |
| Prometheus | `127.0.0.1:9090` | loopback |
| Grafana | `127.0.0.1:3000` | loopback, password file required |

Nginx proxies the UI, authenticated REST API, and WebSocket. It returns `404` for `/api/hooks`, `/api/metrics`, `/mcp`, `/sse`, and `/messages` by default. Prometheus scrapes `/api/metrics` on the private network with `dashboard-token`.

To expose authenticated remote hooks behind TLS:

```bash
CCAM_NGINX_HOOK_POLICY=./deployments/nginx/snippets/hooks-proxy.conf \
CCAM_EDGE_BIND=0.0.0.0 \
npm run docker:full:up
```

Configure the client host:

```bash
export CCAM_DASHBOARD_URL=https://agent-monitor.example.com
export CCAM_HOOK_TOKEN_FILE=/secure/path/hook-token
```

Non-loopback hook URLs must use HTTPS and a hook token. The hook handler remains fail-safe and non-blocking.

To expose MCP through the same TLS edge, also set:

```bash
CCAM_NGINX_MCP_POLICY=./deployments/nginx/snippets/mcp-proxy.conf
```

MCP clients send `Authorization: Bearer <mcp-token>` or `x-mcp-token`. `/health` stays unauthenticated for probes.

### Optional Run Agent image

The default `runtime` target supports monitoring, imports, updates, SSH sources, configuration, and MCP. To run Claude Code or Codex inside the container, build the opt-in target:

```bash
CCAM_DOCKER_TARGET=agent-runtime \
CCAM_AGENT_HOME_MODE=rw \
CCAM_WORKSPACE_MODE=rw \
docker compose up -d --build
```

The `agent-runtime` target installs pinned Claude Code and Codex CLIs. Mount only the credentials and workspace needed for that environment.

### Stop without deleting data

```bash
npm run docker:full:down
```

Named volumes remain. Delete them only after a verified backup.

## Kubernetes

### Prerequisites

- Kubernetes 1.29 or newer is recommended
- a ReadWriteOnce CSI StorageClass
- `agent-monitor-secrets` with the three token keys
- an Ingress controller or Gateway API implementation for public access
- cert-manager or provider-managed TLS
- Prometheus Operator when enabling the `ServiceMonitor`

### Helm

```bash
REGISTRY="ghcr.io/$(gh repo view --json owner -q .owner.login)"
IMAGE_TAG="$(git rev-parse --short HEAD)"
helm upgrade --install agent-monitor deployments/helm/agent-monitor \
  --namespace agent-monitor-production \
  --create-namespace \
  --values deployments/helm/agent-monitor/values-production.yaml \
  --set image.registry= \
  --set image.repository=${REGISTRY}/claude-code-agent-monitor \
  --set image.tag=${IMAGE_TAG} \
  --set mcp.image.registry= \
  --set mcp.image.repository=${REGISTRY}/claude-code-agent-monitor-mcp \
  --set mcp.image.tag=${IMAGE_TAG} \
  --atomic --wait --timeout 10m
```

Prefer `image.digest=sha256:...` after CI publishes the image. The chart supports standard Ingress and Gateway API `HTTPRoute`, but the schema rejects enabling both.

### Kustomize

Render and replace the local image name with an immutable registry reference:

```bash
REGISTRY="ghcr.io/$(gh repo view --json owner -q .owner.login)"
IMAGE_TAG="$(git rev-parse --short HEAD)"
kubectl kustomize deployments/kubernetes/overlays/production \
  | sed "s|ccam-dashboard:2.4.5|${REGISTRY}/claude-code-agent-monitor:${IMAGE_TAG}|g" \
  | kubectl apply --server-side --field-manager=ccam-deployer -f -
```

Optional components:

- `components/mcp-sidecar`: authenticated MCP sidecar plus private Service and NetworkPolicy
- `components/monitoring`: authenticated Prometheus Operator `ServiceMonitor`
- `components/gateway-api`: `HTTPRoute`, replacing the base Ingress
- `components/volume-snapshot`: manual CSI `VolumeSnapshot` template

### Network policy labels

The Helm chart allows same-namespace dashboard access. Cross-namespace dashboard clients need `ccam.dev/dashboard-client=true` on their namespace. Exposed MCP clients need `ccam.dev/mcp-client=true`. MCP is not exposed outside the pod unless `mcp.exposeService=true`.

## Terraform

Terraform deploys the validated Helm chart to an **existing Kubernetes cluster**. This is provider-neutral across EKS, GKE, AKS, OKE, and self-managed Kubernetes. Cloud networking, cluster identity, CSI, TLS, and secret synchronization remain owned by the platform-specific layer.

```bash
cd deployments/terraform
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform validate
terraform plan -out=tfplan
terraform apply tfplan
```

The module enforces one replica, disabled HPA, persistent ReadWriteOnce storage, and mutually exclusive Ingress/Gateway API. It requires an immutable image tag and supports a digest override.

## Backup

The dashboard image includes `sqlite3`. Backups use SQLite's online backup API and verify `PRAGMA integrity_check` before copying the artifact.

```bash
./deployments/scripts/db-backup.sh \
  --env production \
  --namespace agent-monitor-production \
  --output ./backups/
```

The script writes a compressed database and SHA-256 checksum. Optional upload destinations support S3, GCS, and Azure Blob when the corresponding CLI is installed.

## Restore

Restore requires downtime because no dashboard writer may hold the database:

```bash
BACKUP_FILE="$(find ./backups -name 'agent-monitor_production_*.db.gz' -type f -print | sort | tail -1)"
test -n "${BACKUP_FILE}"
./deployments/scripts/db-restore.sh \
  --env production \
  --namespace agent-monitor-production \
  --input "${BACKUP_FILE}"
```

The script verifies the checksum and SQLite integrity, creates a mandatory pre-restore backup, scales the Deployment to zero, mounts the PVC in a restricted helper pod using the current CCAM image, replaces the database, removes WAL/SHM files, verifies integrity again, restores one replica, and runs health checks. If the script exits early after scale-down, an exit trap attempts to restore the writer.

## Deploy and rollback

The deploy orchestrator supports Helm and Kustomize only:

```bash
REGISTRY="ghcr.io/$(gh repo view --json owner -q .owner.login)"
IMAGE_TAG="$(git rev-parse --short HEAD)"
./deployments/scripts/deploy.sh \
  --env production \
  --method helm \
  --registry "${REGISTRY}" \
  --image claude-code-agent-monitor \
  --tag "${IMAGE_TAG}" \
  --skip-build
```

Without `--skip-build`, it uses Buildx to publish amd64/arm64 app and MCP images with SBOM and provenance attestations. Production deploys require confirmation and a successful backup.

Rollback also backs up first:

```bash
./deployments/scripts/rollback.sh \
  --env production \
  --method helm \
  --namespace agent-monitor-production
```

A Helm rollback restores the previous manifest/image. Database restoration is separate and should only be used when a schema or data issue requires it.

## CI supply chain

The active `.github/workflows/ci.yml`:

- runs server, client, and MCP tests
- runs `npm run deploy:validate` as an advisory job (`continue-on-error`, excluded from the pipeline-status gate) that reports findings as annotations
- builds dashboard and MCP images
- scans both with Grype through an immutable action SHA
- publishes amd64/arm64 images to GHCR
- attaches BuildKit SBOM and SLSA provenance
- keyless-signs image digests with Cosign and GitHub OIDC
- publishes releases only after the signed image job succeeds
- uploads desktop assets individually into a draft, attempts each upload up to three times (one initial attempt and two retries), and verifies asset sizes before publication
- resumes unfinished drafts only for the same commit; already published versions remain unchanged

All deployment-related actions are pinned by commit SHA.

## Multi-user deployment (kokpit.profelis.com.tr)

This section covers publishing the cockpit behind nginx in multi-user mode with Google sign-in. nginx terminates TLS; the cockpit listens only on `127.0.0.1:4820` (`DASHBOARD_PORT`).

### nginx

```nginx
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      close;
}

server {
  listen 443 ssl http2;
  server_name kokpit.profelis.com.tr;

  ssl_certificate     /etc/letsencrypt/live/kokpit.profelis.com.tr/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/kokpit.profelis.com.tr/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:4820;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    # The server accepts JSON bodies up to 1 MB, and up to 8 MB on /api/hooks/ingest-transcript.
    client_max_body_size 8m;
  }
}
```

**`X-Forwarded-For` is mandatory (security).** The cockpit trusts a loopback proxy (`trust proxy = loopback`). Without this header every request relayed by nginx looks like `127.0.0.1`. In multi-user mode the cockpit additionally treats a request as local only when the socket is loopback, no `X-Forwarded-*`, `Forwarded` or `X-Real-IP` header is present, and `Host` is loopback; proxied hook requests therefore always need an agent token. Also pass `Host` and `X-Forwarded-Proto` as shown (the session cookie's `Secure` flag depends on it). WebSockets need `Upgrade`/`Connection` and a long `proxy_read_timeout`. Keep `client_max_body_size 8m`: nginx's 1 MB default rejects remote transcript uploads with 413.

### Environment variables and auth.json

Values are read from environment variables or from `~/.ai-cockpit/auth.json`; the environment wins.

| Environment variable | auth.json field | Value |
| --- | --- | --- |
| `COCKPIT_GOOGLE_CLIENT_ID` | `google.clientId` | Google OAuth client ID |
| `COCKPIT_GOOGLE_CLIENT_SECRET` | `google.clientSecret` | Google OAuth client secret |
| `COCKPIT_GOOGLE_REDIRECT_URI` | `google.redirectUri` | `https://kokpit.profelis.com.tr/api/auth/google/callback` |
| `COCKPIT_ALLOWED_DOMAIN` | `allowedDomain` | `profelis.com.tr` |
| `COCKPIT_LOCAL_OWNER_EMAIL` | `localOwnerEmail` | Email of the user who owns new records that arrive without a signed-in user (hooks from the server machine itself, runs started with the system token). Takes effect only once that user exists. Records from the single-user period are not reassigned and stay ownerless. |
| `DASHBOARD_ALLOWED_HOSTS` | (none) | `kokpit.profelis.com.tr` |

```json
{
  "google": {
    "clientId": "...",
    "clientSecret": "...",
    "redirectUri": "https://kokpit.profelis.com.tr/api/auth/google/callback"
  },
  "allowedDomain": "profelis.com.tr",
  "localOwnerEmail": "admin@profelis.com.tr"
}
```

In Google Cloud Console, add `https://kokpit.profelis.com.tr/api/auth/google/callback` to the OAuth client's **Authorized redirect URIs**.

### First admin

While the database has no users the cockpit runs in single-user mode, and adding the first user turns multi-user mode on. Create the admin first:

```bash
ai-cockpit user add admin@profelis.com.tr --role admin
```

Run this with the service's environment (the same `DASHBOARD_DB_PATH` / `DASHBOARD_DATA_DIR`), otherwise it writes to a different database. Sign-up is open to the whole domain: any verified Google account in `COCKPIT_ALLOWED_DOMAIN` (`@profelis.com.tr`) is created automatically on its first sign-in, as a **member with access to all projects**. Nobody has to be invited, and a new user sees every project's sessions until an admin narrows them. Admins check new users on the Users page and set their role and project limits there. To keep someone out, deactivate them on the Users page.

### Agent connection

Each user creates an agent token on their Profile page and runs, on their own machine:

```bash
ai-cockpit-agent connect https://kokpit.profelis.com.tr <token>
```

The certificate is verified against the system CAs; no fingerprint is needed.

### Migration notes

- Push subscriptions created before multi-user mode are not tied to a user; each device must re-create its subscription after signing in.

## Production checklist

- [ ] `CCAM_DEPLOY_VALIDATE_STRICT=1 npm run deploy:validate` passes
- [ ] production dependency advisories reviewed and accepted or remediated
- [ ] `agent-monitor-secrets` has dashboard, hook, and MCP tokens
- [ ] TLS terminates before any public endpoint
- [ ] public hostname is in `DASHBOARD_ALLOWED_HOSTS`
- [ ] exactly one dashboard replica is rendered
- [ ] PVC is ReadWriteOnce and retained
- [ ] a verified backup exists outside the cluster
- [ ] Prometheus target is UP and Grafana dashboards load
- [ ] `/api/hooks`, `/api/metrics`, and MCP are not public unless explicitly enabled
- [ ] rollback image/tag and restore procedure are recorded
- [ ] multi-user: nginx sends `X-Forwarded-For $proxy_add_x_forwarded_for` (mandatory), `Host` and `X-Forwarded-Proto`
- [ ] multi-user: `ai-cockpit user add` was run with the service's environment (same DB path)

## Verified commands

```bash
npm run test:server
npm run test:client
npm run test:mcp
npm run mcp:typecheck
npm run mcp:build
npm run deploy:validate
npm run docker:full:up
npm run monitoring:verify
```
