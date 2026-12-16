# Kullanıcı Yönetimi Uygulama Planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merkez kokpite Google girişi, dört sabit rol, kişiye özel ajan token'ları ve proje bazlı erişim eklemek. Hiç kullanıcı yokken kokpitin bugünkü tek kişilik davranışı aynen korunur.

**Architecture:** Mevcut `security.js` katmanının üstüne bir kimlik ara katmanı (`req.user`) ve bir izin ara katmanı (`requirePermission`) eklenir. Her iş kaydı `owner_user_id` ve `project_key` taşır. Görünürlük tek bir `scopeFor(user)` yardımcısından geçer. Bu yardımcı REST sorgularına, WebSocket yayınına ve push bildirimlerine uygulanır.

**Tech Stack:** Node (Express, `node:test`, `node:crypto`, global `fetch`), SQLite (`server/db.js`), React + react-router + i18n (`client/`, vitest). Yeni paket eklenmez.

**Spec:** `docs/superpowers/specs/2026-12-16-kullanici-yonetimi-design.md`

## Global Constraints

- Yeni npm paketi eklenmez. Gerekirse önce kullanıcıya sorulur.
- İzin verilen Google alan adı: `profelis.com.tr`. Değer yapılandırmadan okunur.
- Google dönüş adresi: `https://kokpit.profelis.com.tr/api/auth/google/callback`.
- Oturum çerezi: adı `cockpit_session`, httpOnly, SameSite=Lax, HTTPS'te Secure, kayan 30 gün. Veritabanında yalnız `sha256` özeti saklanır.
- Roller: `admin`, `lead`, `member`, `viewer`. Arayüzde görünen adları: Yönetici, Ekip lideri, Üye, İzleyici.
- Tabloda karşılığı olmayan uç 403 döner. Kapsam dışındaki bir kaydın detayı istenirse 404 döner.
- `users` tablosu boşken bütün mevcut testler değişmeden geçmelidir.
- Repoda ve commit'lerde başka iç projelerin adı geçmez. Commit'lerde AI imzası ya da Co-Authored-By satırı bulunmaz. `--no-verify` kullanılmaz.
- Arayüz metinleri `client/src/i18n/locales/{tr,en}/` altına yazılır.
- Testler: sunucu için `npm run test:server` (`node --test`), istemci için `npm run test:client`. Tam paket `npm test` ile çalışır.

## Review Focus

1. **Kimlik bilgisi içeren remote adresi:** `https://user:token@git.profelis.com.tr/a/b.git`. Proje anahtarı `git.profelis.com.tr/a/b` olmalı. Kimlik bilgisi asla saklanmamalı ya da yayınlanmamalı. Test Task 1'de.
2. **Erişimi canlıyken daraltılan kullanıcı:** Yönetici, açık WebSocket bağlantısı olan bir üyenin P2 erişimini kaldırır. Bir sonraki P2 olayı o bağlantıya gitmemeli, yani kapsam önbelleğe alınmamalı. Test Task 10'da.
3. **Oturum açıkken pasife alınan kullanıcı ve iptal edilen token:** Bir sonraki istek 401 almalı. Test Task 4 ve Task 7'de.
4. **E-posta büyük/küçük harf farkı:** `Ali@Profelis.com.tr` ile `ali@profelis.com.tr` aynı kullanıcı olmalı. Test Task 2 ve Task 5'te.
5. **`project_key` değeri `null` olan kayıt:** Kısıtlı üye bu kaydı listede, detayda ve WebSocket'te görmemeli. Yönetici görmeli. Test Task 8 ve Task 10'da.

---

### Task 1: Proje anahtarı normalleştirme

**Files:**
- Create: `server/lib/project-key.js`
- Test: `server/__tests__/project-key.test.js`

**Interfaces:**
- Produces: `projectKey({ remoteUrl?: string|null, cwd?: string|null, machine?: string|null }) -> string|null` ve `normalizeRemote(url: string) -> string|null`

- [ ] **Step 1: Write the failing tests**

```js
assert.equal(normalizeRemote("git@github.com:Owner/Repo.git"), "github.com/Owner/Repo");
assert.equal(normalizeRemote("https://GitHub.com/owner/repo/"), "github.com/owner/repo");
assert.equal(normalizeRemote("ssh://git@git.profelis.com.tr:2222/grup/alt/proje.git"), "git.profelis.com.tr/grup/alt/proje");
assert.equal(normalizeRemote("https://u:tok@git.profelis.com.tr/a/b.git"), "git.profelis.com.tr/a/b");
assert.equal(normalizeRemote("not a url"), null);
assert.equal(projectKey({ remoteUrl: null, cwd: null }), null);
assert.match(projectKey({ cwd: tmpRepoWithoutRemote, machine: "mac1" }), /^yerel:mac1:/);
```

- [ ] **Step 2:** Run `node --test server/__tests__/project-key.test.js`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

Kurallar:
- Host küçük harfe çevrilir, yol olduğu gibi korunur.
- `.git` soneki ve sondaki `/` atılır.
- Kullanıcı bilgisi (`user:token@`) ve port atılır.
- Remote yoksa `yerel:<machine||os.hostname()>:<repoKey(cwd)>`. `repoKey` şuradan gelir: `server/lib/repo-label.js:16`. `cwd` yoksa ya da artık mevcut değilse `null` döner.

- [ ] **Step 4:** Testi yeniden çalıştır. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/lib/project-key.js server/__tests__/project-key.test.js
git commit -m "feat(users): proje anahtarı normalleştirme"
```

### Task 2: Şema ve kullanıcı deposu

**Files:**
- Modify: `server/db.js` (yeni tablolar ve sütunlar, mevcut `ALTER TABLE ... ADD COLUMN` kalıbıyla, sütun yoksa)
- Create: `server/lib/users.js`
- Test: `server/__tests__/users.test.js`

**Interfaces:**
- Consumes: `projectKey` (Task 1)
- Produces:
  - `hashSecret(s: string) -> string` (sha256 hex)
  - `newSecret() -> string` (32 bayt, base64url)
  - `createUser({ email, name?, role?, allProjects? }) -> User`
  - `findUserByEmail(email) -> User|null`
  - `getUser(id) -> User|null`
  - `updateUser(id, patch) -> User`
  - `listUsers() -> User[]`
  - `hasUsers() -> boolean` (en az bir etkin kullanıcı var mı)
  - `setProjectAccess(userId, keys: string[])`
  - `getProjectAccess(userId) -> string[]`
  - `listProjectKeys() -> string[]`
  - `User = { id, email, name, role, git_username, active, all_projects, created_at, last_login_at }`

**Şema:**
- `users(id TEXT PK, email TEXT UNIQUE NOT NULL, name TEXT, role TEXT NOT NULL CHECK(role IN ('admin','lead','member','viewer')) DEFAULT 'member', git_username TEXT, active INTEGER NOT NULL DEFAULT 1, all_projects INTEGER NOT NULL DEFAULT 1, created_at, last_login_at)`
- `user_sessions(id_hash TEXT PK, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires_at TEXT NOT NULL, created_at)`
- `agent_tokens(id TEXT PK, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, label TEXT, token_hash TEXT UNIQUE NOT NULL, created_at, last_used_at, revoked_at)`
- `project_access(user_id TEXT REFERENCES users ON DELETE CASCADE, project_key TEXT, PRIMARY KEY(user_id, project_key))`
- Şu tablolara `owner_user_id TEXT` ve `project_key TEXT` sütunları eklenir: `sessions`, `dashboard_runs`, `flow_runs`.
- `remote_sources` ve `push_subscriptions` tablolarına `user_id TEXT` sütunu eklenir.
- İndeksler: `sessions(project_key)` ve `sessions(owner_user_id)`.
- Backfill: `project_key IS NULL` olan oturumlar `projectKey({ remoteUrl: repo_remote_url, cwd })` ile, koşular `cwd` ile doldurulur. Backfill tek bir transaction içinde ve tekrar çalıştırılabilir (idempotent) olmalı.

- [ ] **Step 1: Write failing tests**
  - `createUser({email:"Ali@Profelis.com.tr"})` sonrasında `findUserByEmail("ali@profelis.com.tr")` aynı kimliği döner.
  - Yeni kullanıcının `role` değeri `"member"`, `all_projects` değeri `1`.
  - `hasUsers()` önce `false`, kullanıcı eklendikten sonra `true` döner.
  - `repo_remote_url='git@github.com:a/b.git'` ile eklenmiş bir oturumda backfill çalışınca `project_key` değeri `"github.com/a/b"` olur.
  - `setProjectAccess(u, ["x","y"])` sonrasında `getProjectAccess(u)` sırasız `["x","y"]` döner.
- [ ] **Step 2:** Run `node --test server/__tests__/users.test.js`. Expected: FAIL.
- [ ] **Step 3:** Şemayı ve `users.js`'i yaz. E-posta her zaman küçük harfe çevrilerek saklanır.
- [ ] **Step 4:** Önce `node --test server/__tests__/users.test.js` (PASS), sonra `npm run test:server` (tamamı PASS, mevcut testler etkilenmemeli).
- [ ] **Step 5:** Commit: `feat(users): kullanıcı, oturum, token ve proje erişim şeması`

### Task 3: CLI ile kullanıcı yönetimi

**Files:**
- Create: `scripts/user.js`
- Modify: `bin/ai-cockpit` (`case "$cmd"` bloğuna `user) node "$ROOT/scripts/user.js" "$@" ;;` satırı)
- Test: `server/__tests__/user-cli.test.js`

**Interfaces:**
- Consumes: `createUser`, `updateUser`, `listUsers`, `findUserByEmail` (Task 2)
- Produces: komutlar
  - `ai-cockpit user add <eposta> [--role admin|lead|member|viewer]`
  - `ai-cockpit user list`
  - `ai-cockpit user role <eposta> <rol>`
  - `ai-cockpit user disable <eposta>`

- [ ] **Step 1:** Failing test. Komut `execFileSync("node", ["scripts/user.js","add","a@profelis.com.tr","--role","admin"])` ile geçici bir `DASHBOARD_DB_PATH` üzerinde çalıştırılır. Sonra `list` çıktısında `a@profelis.com.tr` ve `admin` geçmeli. Geçersiz rol verilirse çıkış kodu 1 olmalı ve stderr'de `Geçersiz rol` yazmalı.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): ai-cockpit user komutu`

### Task 4: Kimlik ara katmanı ve oturumlar

**Files:**
- Create: `server/lib/auth.js`
- Modify: `server/index.js:82-85` (`tokenGuard` yerine `authGuard`). Ayrıca `app.set("trust proxy", "loopback")`.
- Test: `server/__tests__/auth-guard.test.js`

**Interfaces:**
- Consumes: Task 2 deposu, `tokensMatch` ve `getDashboardToken` (`security.js`)
- Produces:
  - `createSession(userId) -> { cookieValue, expiresAt }`
  - `destroySession(cookieValue)`
  - `userFromRequest(req) -> User|SystemUser|null`
  - `authGuard(req, res, next)`: `req.user` değerini atar
  - `csrfGuard(req, res, next)`
  - `SYSTEM_USER = { id: "system", role: "admin", all_projects: 1, system: true }`
  - `isMultiUser() -> boolean` (`hasUsers()` ile aynı)

**Davranış:**
- `isMultiUser()` `false` ise: bugünkü `tokenGuard` mantığı aynen uygulanır ve `req.user = SYSTEM_USER` atanır.
- `isMultiUser()` `true` ise:
  - Muaf yollar: `/health`, `/openapi.json`, `/docs`, `/hooks` (hook'ların kendi koruması var) ve `/auth`.
  - Bearer token `DASHBOARD_TOKEN` ile eşleşirse `SYSTEM_USER`.
  - Geçerli ve etkin bir kullanıcıya ait `cockpit_session` çerezi varsa o kullanıcı. Her istekte `expires_at` 30 gün ileri kaydırılır.
  - Bunların hiçbiri yoksa 401 `EUNAUTHORIZED`.
- `csrfGuard`: Çerezle gelen `POST`, `PUT`, `PATCH` ve `DELETE` isteklerinde `Origin` başlığı izinli host listesinde değilse 403 `ECSRF`. Bearer token'la gelen istekler muaftır.

- [ ] **Step 1:** Failing tests:
  - Kullanıcı yokken ve token tanımlı değilken `GET /api/sessions` 200 döner (mevcut davranış).
  - Kullanıcı varken çerezsiz istek 401 döner.
  - `createSession` ile alınan çerezle istek 200 döner.
  - Kullanıcı `updateUser(id,{active:0})` ile pasife alındıktan sonra aynı çerezle istek 401 döner.
  - `DASHBOARD_TOKEN` bearer'ı ile istek 200 döner.
  - Çerezli `POST` isteği `Origin: https://evil.example` ile gelirse 403 döner.
  - `/api/health` her zaman 200 döner.
- [ ] **Step 2:** Run `node --test server/__tests__/auth-guard.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. Çerez Node'un kendi araçlarıyla okunur ve yazılır. `Secure` bayrağı `req.secure` ile belirlenir (`trust proxy` sayesinde `X-Forwarded-Proto` dikkate alınır).
- [ ] **Step 4:** Önce bu test, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): oturum ve kimlik ara katmanı`

### Task 5: Google OIDC girişi

**Files:**
- Create: `server/lib/auth-config.js`, `server/routes/auth.js`
- Modify: `server/index.js` (`app.use("/api/auth", require("./routes/auth"))`)
- Test: `server/__tests__/auth-google.test.js`

**Interfaces:**
- Consumes: Task 2 deposu, `createSession` ve `destroySession` (Task 4)
- Produces:
  - `loadAuthConfig() -> { clientId, clientSecret, redirectUri, allowedDomain, localOwnerEmail, tokenUrl, authUrl }`. Kaynaklar: `~/.ai-cockpit/auth.json`, ardından `COCKPIT_GOOGLE_CLIENT_ID`, `COCKPIT_GOOGLE_CLIENT_SECRET`, `COCKPIT_GOOGLE_REDIRECT_URI`, `COCKPIT_ALLOWED_DOMAIN`, `COCKPIT_LOCAL_OWNER_EMAIL` ortam değişkenleri. `tokenUrl` varsayılanı `https://oauth2.googleapis.com/token`, testte değiştirilebilir. `authUrl` varsayılanı `https://accounts.google.com/o/oauth2/v2/auth`.
  - Rotalar:
    - `GET /api/auth/google/start` -> 302
    - `GET /api/auth/google/callback` -> 302 `/`, ya da `/giris?hata=<kod>`
    - `POST /api/auth/logout` -> 204
    - `GET /api/auth/me` -> `{ user, permissions: string[], multiUser: boolean }`

**Davranış:**
- `start`: `state`, `nonce` ve PKCE `code_verifier` üretir. Bunları HMAC imzalı, 10 dakika ömürlü `cockpit_oidc` çerezinde saklar. Yönlendirmede şu parametreler bulunur: `hd=<allowedDomain>`, `scope=openid email profile`, `code_challenge_method=S256`.
- `callback` kontrolleri:
  - `state` eşleşmeli.
  - Kod, `tokenUrl` adresine `fetch` ile gönderilir ve takas edilir.
  - `id_token` payload'ı base64url ile çözülür. İmza doğrulanmaz, gerekçesi spec'te.
  - Kontrol edilen alanlar: `iss ∈ {accounts.google.com, https://accounts.google.com}`, `aud === clientId`, `exp` geçmemiş olmalı, `nonce` eşleşmeli, `email_verified === true`, `hd === allowedDomain` ve e-posta `@`+`allowedDomain` ile bitmeli.
  - Kullanıcı bulunamazsa `createUser({ email, name })` ile oluşturulur (üye, tüm projeler).
  - Kullanıcı pasifse `hata=pasif`.
  - Başarılı girişte `last_login_at` güncellenir.
- Hata kodları: `alan`, `dogrulanmamis`, `durum`, `pasif`, `takas`.

- [ ] **Step 1:** Failing tests. Testlerde `tokenUrl` yerel bir sahte HTTP sunucusuna yönlendirilir. Bu sunucu verilen payload ile `id_token` döner.
  - Mutlu yol: 302 `/` ve `Set-Cookie: cockpit_session`. `me` çağrısı `role:"member"` döner.
  - `hd` alanı `gmail.com` olursa `hata=alan`.
  - `email_verified:false` ise `hata=dogrulanmamis`.
  - `state` değiştirilirse `hata=durum`.
  - Pasif kullanıcı `hata=pasif` alır.
  - `Ali@Profelis.com.tr` ile var olan `ali@` kullanıcısına giriş yapılır.
  - `logout` sonrasında `me` 401 döner.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): Google ile giriş`

### Task 6: Roller ve izin tablosu

**Files:**
- Create: `server/lib/permissions.js`
- Modify: `server/index.js` (`authGuard` ve `csrfGuard`'dan sonra `app.use("/api", requirePermission)`)
- Test: `server/__tests__/permissions.test.js`

**Interfaces:**
- Consumes: `req.user` (Task 4)
- Produces:
  - `PERMISSIONS = ["veri:oku","proje:tumu","kosu:baslat","onay:ver","token:kendi","ayar:yaz","kullanici:yonet"]`
  - `ROLE_PERMISSIONS: Record<role, string[]>`. Değerler spec'in bölüm 3'teki tablosundan alınır. `member` rolü `onay:ver` iznine sahip değildir. Kendi koşusunda onay verebilmesi Task 9'da ayrıca kontrol edilir.
  - `can(user, perm) -> boolean`
  - `ROUTE_TABLE: Array<{ method: string, pattern: RegExp, perm: string|null }>`. `perm: null` yalnız `/auth/*` ve muaf yollar içindir.
  - `requirePermission(req,res,next)`: eşleşme yoksa 403 `ENOROUTEPERM`, izin yoksa 403 `EFORBIDDEN`.
  - `listAppRoutes(app) -> Array<{method, path}>`: Express router yığınını dolaşır.

**Eşleme kuralı:**
- `GET` istekleri `veri:oku` izni ister.
- Spec'te `ayar:yaz` olarak listelenen router'ların tüm metodları `ayar:yaz` ister: settings, pricing, models, ccr, alerts, webhooks, cc-config, codex-config, remote-sources, import, updates, metrics, headroom yazma uçları, ve `readonly-query` ile `data-transfer` kullanan uçlar. Bunlarda `GET` de `ayar:yaz` ister.
- İş başlatan uçlar `kosu:baslat` ister: run, flows, dispatches, community, plan ve worktrees yazma uçları.
- Onay uçları `onay:ver` ister: flow approvals, ag-ui, decisions yazma uçları.
- `/api/users*` uçları `kullanici:yonet` ister.
- `/api/me/*` uçları `token:kendi` ister.

- [ ] **Step 1:** Failing tests:
  - Bütünlük: `listAppRoutes(createApp())` içindeki her rota `ROUTE_TABLE` içinde bir satırla eşleşmeli. Eşleşmeyen rotalar listelenerek `assert.deepEqual(unmatched, [])` ile kontrol edilir.
  - `viewer` için `POST /api/run` 403 döner.
  - `member` için `PUT /api/settings/...` 403 döner.
  - `lead` için `POST /api/run` izin kontrolünden geçer (403 olmamalı).
  - `admin` için `GET /api/users` 200 döner.
  - Tek kişilik kipte (SYSTEM_USER) mevcut testler etkilenmez.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Önce eşlenmemiş rotalar listesini üret, sonra tabloyu doldur.
- [ ] **Step 4:** Run, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): rol ve izin tablosu, eşlenmemiş uç reddedilir`

### Task 7: Ajan token'ları ve verinin kişiye bağlanması

**Files:**
- Create: `server/routes/users.js` (yönetici uçları ve `/me`)
- Modify:
  - `server/lib/security.js` (`hookGuard` ve `remotePushGuard`): ortak token eşleşmezse `agent_tokens` tablosuna bakılır ve `req.user` atanır.
  - Oturum ekleme ve güncelleme noktaları: hook ingest, transcript ingest, remote-sync, codex, cursor ve gemini ingest. Bu noktalarda `owner_user_id` ve `project_key` yazılır. Kurucu bu noktaları `grep -n "INSERT INTO sessions\|INSERT OR" server` ile bulur ve tek bir yardımcıdan geçirir: `stampSession(sessionId, { ownerUserId, remoteUrl, cwd, machine })`, `server/lib/users.js` içinde.
  - `server/lib/remote-sync.js`: kaynağın `user_id` değeri sahip olarak kullanılır.
  - `run-spawner`, `flows` ve `dispatches` başlatma noktaları: sahip `req.user.id`, proje `projectKey({cwd})`.
- Test: `server/__tests__/agent-tokens.test.js`

**Interfaces:**
- Consumes: Task 1, 2, 4, 6
- Produces:
  - `createAgentToken(userId, label) -> { id, token }`. Düz metin token yalnız bu çağrıda döner.
  - `revokeAgentToken(userId, id)`
  - `userForAgentToken(token) -> User|null`. Bu çağrı `last_used_at` alanını günceller.
  - `stampSession(...)`
  - Rotalar:
    - `GET /api/users`
    - `PATCH /api/users/:id`: `{ role?, active?, git_username?, all_projects?, projects? }`
    - `GET /api/users/projects`: `listProjectKeys()`
    - `GET /api/me`
    - `PATCH /api/me`: `{ name?, git_username? }`
    - `GET|POST /api/me/tokens`
    - `DELETE /api/me/tokens/:id`

**Sahip kuralları:**
- Ajan token'ıyla gelen veri token sahibine yazılır.
- Ortak hook token'ıyla gelen ya da token'sız loopback'ten gelen veri `localOwnerEmail` ayarındaki kullanıcıya yazılır. Ayar yoksa `null`.
- SSH kaynağından gelen veri `remote_sources.user_id` değerine yazılır.
- Bir oturumun sahibi bir kez atandıysa sonraki olaylarla değişmez.

- [ ] **Step 1:** Failing tests:
  - Token üretilir. Bu token'ı `x-ccam-hook-token` başlığında taşıyan bir hook POST'u gelir. Oluşan oturumun `owner_user_id` değeri token sahibidir. `project_key` değeri hook'taki `cwd`'den üretilmiştir.
  - Token iptal edildikten sonra aynı istek 401 döner.
  - Başkasının token'ını `DELETE` ile silmeye çalışmak 404 döner.
  - Yönetici olmayan kullanıcının `PATCH /api/users/:id` isteği 403 döner.
  - `PATCH` ile `projects:["github.com/a/b"], all_projects:0` gönderilince `getProjectAccess` bu değeri döner.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): kişiye özel ajan token'ları ve kayıt sahipliği`

### Task 8: Kapsam yardımcısı ve oturum verisi uçları

**Files:**
- Create: `server/lib/scope.js`
- Modify: `server/routes/sessions.js`, `agents.js`, `events.js`, `stats.js` (`server/index.js`'teki `statsRouter`), `analytics.js`. Token kullanımı ve maliyet sorguları da bu dosyalardadır.
- Create: `server/__tests__/helpers/two-projects.js` (fikstür)
- Test: `server/__tests__/scope-sessions.test.js`

**Interfaces:**
- Consumes: `can` (Task 6), `getProjectAccess` (Task 2)
- Produces:
  - `scopeFor(user) -> null | Set<string>`. Her çağrıda veritabanından okunur, önbellek tutulmaz.
  - `scopeSql(user, column = "s.project_key") -> { sql: string, params: any[] }`. Kısıtsız kullanıcı için `{ sql: "1=1", params: [] }`. Kısıtlı kullanıcı için `column IN (?, ?, ...)`. Kümesi boşsa `0=1`. `NULL` değerli kayıtlar dışarıda kalır.
  - `ownerSql(req, column = "s.owner_user_id")`: `?owner=me` varsa `column = ?`, yoksa `1=1`.
  - `canSeeProject(user, key) -> boolean`
  - Fikstür: `seedTwoProjects(db) -> { admin, member, p1Session, p2Session, nullSession }`. Üyenin yalnız P1'e erişimi vardır.

- [ ] **Step 1:** Failing tests. Üyenin çerezi ile:
  - `GET /api/sessions` yalnız `p1Session` döner. `p2Session` ve `nullSession` dönmez.
  - `GET /api/sessions/<p2>` 404 döner. Transcript ve olay alt uçları da 404 döner.
  - Agents ve events listelerinde P2 kaydı yoktur.
  - Stats ve analytics toplamları yalnız P1'in maliyetini içerir.
  - `?owner=me` yalnız üyenin kendi oturumlarını döner.
  - Yönetici üç oturumu da görür.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Bütün sorgular `scopeSql` ile kesilir. `agents`, `events` ve `token_usage` sorgularına `JOIN sessions s ON s.id = <tablo>.session_id` eklenir.
- [ ] **Step 4:** Run, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): proje kapsamı, oturum ve analiz uçları`

### Task 9: Kapsam, diğer iş verisi uçları

**Files:**
- Modify: `server/routes/` altında `run.js`, `flows.js`, `dispatches.js`, `worktrees.js`, `decisions.js`, `memory-map.js`, `rereads.js`, `telemetry.js`, `suggestions.js`, `alerts.js` (olaylar), `community.js`, `ag-ui.js`. Ayrıca `agent-lanes` ve `import` uçları ve dışa aktarma uçları. Kurucu `grep -rn "export" server/routes` ile bulur.
- Test: `server/__tests__/scope-work.test.js`

**Interfaces:**
- Consumes: Task 8 yardımcıları, `projectKey` (Task 1)
- Produces: `assertCwdAllowed(user, cwd)`, `server/lib/scope.js` içinde. Proje anahtarı çözülemezse ya da kapsam dışındaysa `status: 403` ile hata fırlatır.

**Kurallar:**
- İş başlatan uçlar ve `/api/run/cwds|files|binary` uçları `assertCwdAllowed` çağırır.
- `cwds` listesi yalnız kapsamdaki projeleri döner.
- Dosya okuma, erişimi olan proje köklerinin altında yapılır. `realpath` ile kontrol edilir, böylece `..` ve symlink yoluyla kaçış engellenir.
- Onay uçlarında üye rolündeki kişi yalnız `owner_user_id === req.user.id` olan koşulara onay verebilir. Sahibi olmayan koşullarda yalnız `admin` ve `lead` onay verebilir.
- İş tahtası: tahtanın `project_key` değerine erişimi olmayan kullanıcı `GET /api/community*` isteğinde boş tahta değil 404 alır.
- Dışa aktarma yalnız kapsamdaki kayıtları içerir.

- [ ] **Step 1:** Failing tests. `seedTwoProjects` fikstürü koşu, akış ve dispatch kayıtlarıyla genişletilir.
  - Üye P2 koşusunu listede göremez, detayını açınca 404 alır.
  - Üyenin `POST /api/run` isteği P2 klasöründe 403 döner.
  - `/api/run/files?path=<p2>/x` 403 döner.
  - `/api/run/files?path=<p1>/../<p2>/x` 403 döner.
  - Üye başkasının P1 koşusundaki onaya 403 alır, kendi koşusundaki onayda 200.
  - Dışa aktarılan JSON'da P2 kimliği geçmez.
  - Tahta projesine erişimi olmayan üye 404 alır.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): proje kapsamı, koşu, akış, tahta ve dışa aktarma`

### Task 10: WebSocket ve push bildirimi süzgeci

**Files:**
- Modify:
  - `server/websocket.js`: bağlanırken `userFromRequest` çalışır. Çok kullanıcılı kipte kullanıcı yoksa bağlantı 401 ile kapatılır. `ws.user` atanır.
  - `broadcast`: her bağlantı için `canSeeProject` kontrolü yapılır.
  - `server/lib/push.js`: abonelik `user_id` ile kaydedilir, gönderimde aynı süzgeç uygulanır.
- Test: `server/__tests__/scope-ws.test.js`

**Interfaces:**
- Consumes: `userFromRequest` (Task 4), `scopeFor` ve `canSeeProject` (Task 8)
- Produces: `projectKeyForPayload(type, data) -> string|null|undefined`. Öncelik sırası: `data.project_key`, sonra `data.session_id` (ya da `data.sessionId`, `data.session?.id`) üzerinden `sessions` tablosu, sonra `data.run_id` üzerinden koşu tabloları. `undefined` "projeyle ilgisiz sistem olayı" demektir ve herkese gider. `null` "proje bilinmiyor" demektir ve yalnız kısıtsız kullanıcılara gider.

- [ ] **Step 1:** Failing tests:
  - İki istemci bağlanır: yönetici ve üye.
  - P2 oturumuna bir olay yayınlanır: yönetici alır, üye almaz.
  - P1 olayını ikisi de alır.
  - `null` projeli oturum olayını yalnız yönetici alır.
  - Yönetici, bağlantı açıkken üyenin P1 erişimini kaldırır. Sonraki P1 olayını üye almaz.
  - Çok kullanıcılı kipte çerezsiz WebSocket bağlantısı reddedilir.
  - P2 için gönderilen push bildirimi üyenin aboneliğine gitmez. Gönderim fonksiyonu taklit edilir ve çağrılan abonelikler kontrol edilir.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Yayın yükü değiştirilmez, yalnız alıcılar süzülür.
- [ ] **Step 4:** Run, sonra `npm run test:server`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): WebSocket ve push bildirimlerinde proje süzgeci`

### Task 11: İstemci, giriş, kullanıcı çubuğu ve "Benim işlerim"

**Files:**
- Create:
  - `client/src/lib/auth.tsx`: `AuthProvider`, `useAuth()` -> `{ user, permissions, multiUser, can(perm), mineOnly, setMineOnly }`
  - `client/src/pages/Login.tsx`
  - `client/src/components/UserMenu.tsx`
- Modify:
  - `client/src/App.tsx`: `AuthProvider` sarmalayıcısı ve `giris` rotası. `multiUser && !user` ise `/giris`'e yönlendir.
  - Layout üst çubuğu: `UserMenu` ve "Benim işlerim / Herkes" anahtarı.
  - API istemcisi: 401 gelirse `/giris`'e yönlendir. `mineOnly` açıkken liste isteklerine `owner=me` ekle.
- i18n: yeni `client/src/i18n/locales/{tr,en}/auth.json` dosyaları.
- Test: `client/src/pages/__tests__/Login.test.tsx`, `client/src/components/__tests__/UserMenu.test.tsx`

**Davranış:**
- Tek kişilik kipte (`multiUser:false`) arayüz bugünküyle aynıdır. Anahtar ve menü görünmez.
- `mineOnly` varsayılan olarak `true` ve `localStorage`'da saklanır.
- Giriş hata kodlarının Türkçe metinleri:
  - `alan`: "Yalnız şirket hesabıyla giriş yapılabilir."
  - `dogrulanmamis`: "E-posta adresi doğrulanmamış."
  - `durum`: "Giriş süresi doldu, tekrar deneyin."
  - `pasif`: "Hesabınız pasif. Yöneticinize başvurun."
  - `takas`: "Google ile bağlantı kurulamadı."
- `can()` false dönen eylemlerin düğmeleri gizlenir.

- [ ] **Step 1:** Failing tests:
  - `/giris?hata=alan` adresinde "Yalnız şirket hesabıyla" metni görünür.
  - Düğmenin bağlantısı `/api/auth/google/start`.
  - `UserMenu` ad, rol etiketi ("Üye") ve çıkış düğmesini gösterir.
  - Anahtar değiştirilince `localStorage` güncellenir.
  - `multiUser:false` iken menü render edilmez.
- [ ] **Step 2:** Run `npm run test:client`. Expected: FAIL.
- [ ] **Step 3:** Implement. Mevcut bileşen ve stil kalıpları kullanılır.
- [ ] **Step 4:** Run `npm run test:client`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): giriş sayfası, kullanıcı menüsü ve benim işlerim filtresi`

### Task 12: Kullanıcılar ve Profil sayfaları

**Files:**
- Create: `client/src/pages/Users.tsx`, `client/src/pages/Profile.tsx`
- Modify:
  - `client/src/App.tsx`: `kullanicilar` ve `profil` rotaları.
  - Navigasyon: Kullanıcılar bağlantısı yalnız `can("kullanici:yonet")` ise görünür.
  - Uzak kaynak formu: kişi seçimi (`user_id`).
  - `client/src/i18n/locales/{tr,en}/auth.json`.
- Test: `client/src/pages/__tests__/Users.test.tsx`, `client/src/pages/__tests__/Profile.test.tsx`

**Interfaces:**
- Consumes: Task 7 rotaları, Task 11 `useAuth`

**Davranış:**
- **Kullanıcılar sayfası:** Tabloda e-posta, ad, rol seçici, etkin anahtarı, git kullanıcı adı, son giriş ve "Tüm projeler" anahtarı bulunur. "Tüm projeler" kapatılınca `GET /api/users/projects` listesinden çoklu seçim açılır. Her değişiklik `PATCH /api/users/:id` ile kaydedilir.
- **Profil sayfası:** Ad ve git kullanıcı adı alanları, token listesi (etiket, oluşturma tarihi, son kullanım, iptal düğmesi) ve "Yeni token" düğmesi. Üretilen token bir kez gösterilir. Altında kopyalanabilir bir komut bulunur: `ai-cockpit-agent connect https://<host>:4821 <token> <fingerprint>`. Parmak izi mevcut `server-info` ucundan alınır.

- [ ] **Step 1:** Failing tests:
  - Kullanıcılar sayfasında rol değiştirilince doğru gövdeyle `PATCH` çağrılır (fetch taklit edilir).
  - "Tüm projeler" kapatılınca proje listesi görünür.
  - Profil sayfasında token üretilince düz token ve connect komutu görünür. Liste yenilendiğinde düz token görünmez.
  - Token iptal edilince `DELETE` çağrılır.
- [ ] **Step 2:** Run `npm run test:client`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run test:client`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(users): kullanıcı yönetimi ve profil sayfaları`

### Task 13: Yayın belgesi, tam paket ve tarayıcı kontrolü

**Files:**
- Modify:
  - `docs/DEPLOYMENT.md`: `kokpit.profelis.com.tr` için nginx örnek ayarı (`proxy_set_header X-Forwarded-Proto $scheme`, `Upgrade`/`Connection` ile WebSocket desteği). Ayrıca `auth.json` alanları, Google Cloud'da eklenecek yönlendirme adresi, `DASHBOARD_ALLOWED_HOSTS=kokpit.profelis.com.tr` ve ilk yöneticiyi açma komutu.
  - `docs/NASIL_KULLANILIR.md`: kısa bir "Kullanıcılar ve erişim" bölümü.
- Create: `scripts/dev-login.js`. Yalnız geliştirme ortamında, bir kullanıcı için oturum çerezi basar. `NODE_ENV=production` iken ya da kokpit loopback dışında bir adrese bağlıysa reddeder.

- [ ] **Step 1:** `npm test` çalıştır. Expected: sunucu ve istemci testlerinin tamamı PASS.
- [ ] **Step 2:** Tek kişilik kip kontrolü: kullanıcısız bir veritabanıyla `bin/ai-cockpit restart` ve `curl -s localhost:4820/api/auth/me`. Expected: `"multiUser":false`. Arayüz bugünkü gibi açılır.
- [ ] **Step 3:** Çok kullanıcılı kontrol. Geçici bir veritabanında `ai-cockpit user add` ile bir yönetici ve bir üye açılır, P1 ve P2 için örnek oturumlar eklenir. `scripts/dev-login.js` ile çerezler alınır. Tarayıcıda şunlar kontrol edilir:
  - Yönetici iki projeyi de görür.
  - Kullanıcılar sayfasından üye P1 ile sınırlanır.
  - Üye çerezine geçilince P2 listede yoktur, P2 detay bağlantısı "bulunamadı" ekranı verir.
  - "Benim işlerim" anahtarı listeyi değiştirir.
  - Profil sayfasında token üretilir.
  - Gerçek Google girişi, kullanıcı client ID'yi verdikten sonra yapılır.
- [ ] **Step 4:** Commit: `docs(users): yayın ve kullanım belgeleri`
