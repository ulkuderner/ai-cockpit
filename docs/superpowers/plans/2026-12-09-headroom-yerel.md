# Headroom kokpitte: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Headroom'un tüm avantajlarını (sıkıştırma vekili, yönlendirme, tasarruf panosu, öğrenimler, eklentiler, durum satırı) kokpitin içinde sunmak ve kokpitin başlattığı her ajan çalıştırmasını otomatik olarak vekilden geçirmek.

**Architecture:** Python motoru (`headroom-ai`) olduğu gibi kalır; kokpit onu kendi launchd ajanıyla 6767'de çalıştırır, `/stats` ile izler ve çalıştırma başına ortam değişkeniyle ajanları yönlendirir. Yeni sunucu modülü `server/lib/headroom/` altında, rotalar `/api/headroom`, arayüz Ayarlar ve Analitik'te.

**Tech Stack:** Node (Express, better-sqlite3 uyumlu `db`), React + Vite + TypeScript, Vitest, launchd (`launchctl`), headroom-ai 0.45.0 CLI.

**Spec:** `docs/superpowers/specs/2026-12-09-headroom-yerel-design.md`

## Global Constraints

- Motor komutu: `<HEADROOM_PYTHON> -P -m headroom.cli`; varsayılan `HEADROOM_PYTHON` = `~/Library/Application Support/Headroom/headroom/runtime/venv/bin/python3`.
- Port 6767, host 127.0.0.1. Vekil bayrakları: `proxy --host 127.0.0.1 --port 6767 --no-http2 --no-rate-limit --learn --no-memory-tools --no-memory-context`. `--log-messages` asla.
- launchd etiketi `net.ai-cockpit.headroom`, dosya `~/Library/LaunchAgents/net.ai-cockpit.headroom.plist`, `KeepAlive` true, `ThrottleInterval` 30.
- Ayar dosyası `~/.ai-cockpit/headroom.json` (`AI_COCKPIT_HOME` varsa onun altında). Anahtarlar ve varsayılanlar: `enabled: true`, `autoStart: true`, `globalRouting: false`, `learnAfterFlow: true`, `learnModel: null`, `python: null`.
- Genel ayar düzenlemelerinde çit: `# >>> ai-cockpit:headroom >>>` / `# <<< ai-cockpit:headroom <<<` (TOML ve kabuk); JSON'da `env` anahtarı + yan dosyada kayıt. Her düzenlemeden önce `<dosya>.ai-cockpit-<ISO zaman>.bak`.
- Hiçbir indirme, kurulum, launchd ajanı yazımı ya da `learn --apply`, istekte geçerli bir onay belirteci (`confirm`) yoksa yapılmaz.
- Kokpit veritabanına istem içeriği yazılmaz; yalnız sayılar.
- Arayüz metinleri Türkçe; her yeni i18n anahtarı tüm yerel dosyalara eklenir (`.claude/rules/i18n-parity.md`). Belgelerde başka iç projelerin adları geçmez. Commit'lerde AI atfı yok, `--no-verify` yok, push yok.
- Hiçbir yeni npm bağımlılığı eklenmez.

## Review Focus

- Vekil yanıt vermiyor ya da 6767'de başka süreç var (Headroom.app): çalıştırmalar yönlendirmesiz başlamalı, kokpit portu almaya çalışmamalı. Test: Task 1 `routeEnv` sağlıksız, Task 2 `start` port dolu.
- Motor yolu yok ya da bozuk: tüm ekran "motor yok" demeli, hiçbir rota 500 vermemeli. Test: Task 1 `status` motor yok.
- Genel yönlendirme açıkken vekil kalıcı düşüyor: N=3 ardışık başarısız denetimden sonra yönlendirme geri alınmalı. Test: Task 8.
- Kullanıcının `settings.json`'unda zaten başka bir `ANTHROPIC_BASE_URL` var (ör. Headroom.app'in 6767'si ya da başka sağlayıcı): üzerine yazılmamalı, durum "başka yönlendirme var" demeli. Test: Task 8.
- Eşzamanlı iki akış koşusu: kazanç "yaklaşık" bile gösterilmemeli. Test: Task 4.

---

### Task 1: Çekirdek: ayarlar, durum, `routeEnv`

**Files:**
- Create: `server/lib/headroom/config.js`, `server/lib/headroom/status.js`, `server/lib/headroom/route-env.js`
- Test: `server/__tests__/headroom-core.test.js`

**Interfaces:**
- Produces:
  - `config.read(): HeadroomConfig`, `config.write(patch: Partial<HeadroomConfig>): HeadroomConfig`, `config.pythonPath(cfg): string`
  - `status.get({ fetchImpl?, probePort?, fsImpl? }): Promise<HeadroomStatus>` with `HeadroomStatus = { engine: { path, version|null, present: boolean }, port6767: "free"|"cockpit"|"other", healthy: boolean, legacy8787: boolean, globalRouting: "off"|"on"|"foreign" }`
  - `routeEnv(agent: "claude"|"codex", { now?, health? }): Promise<Record<string,string>>` — sağlık önbelleği 10 sn.
  - `routeEnv` claude için `{ ANTHROPIC_BASE_URL: "http://127.0.0.1:6767" }`; codex için Task 3'ün belirlediği değerler; sağlıksız ya da `enabled:false` ise `{}`.

- [ ] **Step 1: Failing tests**

```js
test("routeEnv returns proxy url when healthy", async () => {
  expect(await routeEnv("claude", { health: async () => true })).toEqual({ ANTHROPIC_BASE_URL: "http://127.0.0.1:6767" });
});
test("routeEnv returns {} when unhealthy or disabled", async () => {
  expect(await routeEnv("claude", { health: async () => false })).toEqual({});
});
test("status reports engine missing without throwing", async () => {
  const s = await status.get({ fsImpl: { existsSync: () => false }, fetchImpl: rejecting, probePort: async () => "free" });
  expect(s.engine.present).toBe(false); expect(s.healthy).toBe(false);
});
test("status distinguishes cockpit vs other owner of 6767", ...) // launchctl list çıktısında etiket var mı
```

- [ ] **Step 2: Run** `npx vitest run server/__tests__/headroom-core.test.js` → FAIL (modül yok).
- [ ] **Step 3: Implement.** Port sahibi: `lsof -nP -iTCP:6767 -sTCP:LISTEN -t` pid'i, `launchctl list net.ai-cockpit.headroom` pid'iyle karşılaştırılır. Sürüm: `<python> -P -m headroom.cli --version` (bir kez, önbellekli). Sağlık: `GET http://127.0.0.1:6767/stats`, 1500 ms zaman aşımı, JSON ve `summary` alanı varsa sağlıklı.
- [ ] **Step 4: Run** aynı komut → PASS.
- [ ] **Step 5: Commit** `feat(headroom): ayarlar, durum ve çalıştırma yönlendirmesi çekirdeği`

### Task 2: launchd ajanı, başlat/durdur, rotalar, Ayarlar rozeti

**Files:**
- Create: `server/lib/headroom/agent.js`, `server/routes/headroom.js`, `client/src/components/settings/HeadroomPanel.tsx`
- Modify: `server/index.js` (`app.use("/api/headroom", require("./routes/headroom"))`, `/api/models` satırının yanına), `client/src/pages/Settings.tsx`, i18n dosyaları
- Test: `server/__tests__/headroom-agent.test.js`, `server/__tests__/headroom-route.test.js`

**Interfaces:**
- Consumes: Task 1 `status.get`, `config`.
- Produces: `agent.plist(cfg): string`, `agent.start({ confirm, execImpl? }): Promise<HeadroomStatus>`, `agent.stop({ execImpl? })`, `agent.installed(): boolean`. Rotalar: `GET /api/headroom/status`, `POST /api/headroom/start` (gövde `{ confirm: true }` ilk kurulumda zorunlu), `POST /api/headroom/stop`, `GET|PATCH /api/headroom/config`.

- [ ] **Step 1: Failing tests**
  - `plist(cfg)` çıktısı `<key>KeepAlive</key><true/>`, `<integer>30</integer>` (ThrottleInterval), yukarıdaki bayrakları ve `--log-messages` içermez.
  - `start` port `other` iken `409` ve `{ reason: "port-busy" }` döner, `launchctl` çağrılmaz.
  - `start` plist yokken `confirm` yoksa `428` ve `{ needsConfirm: true, writes: [plistPath] }`.
  - `stop` `launchctl bootout gui/<uid>/net.ai-cockpit.headroom` çağırır.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `launchctl bootstrap gui/<uid> <plist>` / `bootout`. `autoStart` true ve plist varsa kokpit açılışında port boşsa `start` çağrılır (`server/index.js` başlangıç kancası). Panel: rozet (`Kokpitte çalışıyor`, `Headroom.app'te çalışıyor`, `Kapalı`, `Motor yok`), Başlat/Durdur, ilk başlatmada yazılacak dosyayı gösteren onay penceresi, 8787 uyarısı, ayar anahtarları.
- [ ] **Step 4: Run** sunucu ve istemci testleri (`npm run test:server`, `npm run test:client`) → PASS; ekran anlık görüntüsü değişikliği bilerek güncellenir.
- [ ] **Step 5: Commit** `feat(headroom): vekil kendi launchd ajanıyla; Ayarlar'da durum ve başlat/durdur`

### Task 3: Kokpit çalıştırmalarına ve akışlara otomatik yönlendirme

**Files:**
- Modify: `server/lib/run-spawner.js:338-340` (yerel değilse `Object.assign(env, await routeEnv("claude"))`; `spawnRun` senkron ise önbellekteki son sağlık değerini kullanan `routeEnvSync` eklenir), `server/lib/codex-run-spawner.js`, `server/lib/flows/agents.js` (`runCodex`), `server/lib/reviewer.js:438` (`reviewEnv`)
- Modify: `server/lib/headroom/route-env.js` (`routeEnvSync`)
- Test: `server/__tests__/headroom-routing.test.js`

**Interfaces:**
- Consumes: Task 1 `routeEnv`.
- Produces: `routeEnvSync(agent): Record<string,string>` (son bilinen sağlık, arka planda yenilenir). Her çalıştırma kaydına `headroom: "routed"|"direct"` alanı ve yönlendirmesizse olay `headroom_direct`.

- [ ] **Step 0: Codex doğrulaması (spike).** Abonelik girişli Codex ile `codex exec -c model_providers.headroom.base_url=http://127.0.0.1:6767/v1 -c model_providers.headroom.name=headroom -c model_provider=headroom "say ok"` dene (vekil Headroom.app'te çalışırken). Çalışırsa bu `-c` argümanları `routeEnv("codex")` yerine `routeArgs("codex")` olarak döner; çalışmazsa Codex yönlendirmesi atlanır ve spec'e not düşülür. Sonucu plana not et.
- [ ] **Step 1: Failing tests**
  - Yerel model çalıştırmasında (`local.baseUrl` var) `ANTHROPIC_BASE_URL` yerel adres kalır.
  - Sağlıklıyken normal çalıştırmada `ANTHROPIC_BASE_URL === "http://127.0.0.1:6767"` ve kayıtta `headroom: "routed"`.
  - Sağlıksızken env'de `ANTHROPIC_BASE_URL` process.env'den gelir ya da yoktur, kayıtta `headroom: "direct"`.
  - `flows/agents.js` opencode yolu `routeEnv`'i çağırmaz.
  - `reviewEnv("claude")` sağlıklıyken vekil adresini içerir.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:server` → PASS.
- [ ] **Step 5: Commit** `feat(headroom): kokpit çalıştırmaları ve akış adımları vekilden geçer`

### Task 4: Tasarruf kayıtları ve akış koşusu başına kazanç

**Files:**
- Create: `server/lib/headroom/savings.js`
- Modify: `server/db.js` (tablo `headroom_snapshots(at TEXT, saved_usd REAL, saved_tokens INTEGER, requests INTEGER, per_agent_json TEXT, per_project_json TEXT)`; `flow_runs`'a migrasyon güvenli `ALTER TABLE ... ADD COLUMN headroom_saved_usd REAL`, `headroom_saved_tokens INTEGER`, `headroom_exact INTEGER`), `server/lib/flows/runner.js` (koşu başı ve sonu), görev satırı ve koşu ekranı bileşenleri
- Test: `server/__tests__/headroom-savings.test.js`

**Interfaces:**
- Produces: `savings.snapshot({ fetchImpl? }): Promise<Snapshot|null>`, `savings.diff(a: Snapshot, b: Snapshot, { cwd, overlapping }): { usd, tokens, exact } | null`, `savings.startPoller(intervalMs = 300000)`.
- `/stats` eşlemesi: `summary.cost.total_saved_usd`, `summary.compression.total_tokens_saved_all_layers`, `summary.api_requests`, `agent_usage.agents[]`, `savings.per_project`.

- [ ] **Step 1: Failing tests**
  - `diff` `per_project` anahtarı koşunun `cwd`'sinden türetilen anahtarla eşleşiyorsa `exact: true` ve o projenin farkını döner (anahtar türetimi motor kaynağından okunur: `headroom/` paketinde `per_project` yazan fonksiyonu bul, aynı karmayı uygula).
  - Eşleşmezse toplam fark, `exact: false`.
  - `overlapping: true` ve eşleşme yoksa `null`.
  - Vekil kapalıyken `snapshot` `null`, koşu hata vermez.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(headroom): tasarruf anlık görüntüleri ve akış koşusu başına kazanç`

### Task 5: Analitik > Tasarruf sayfası

**Files:**
- Modify: `server/routes/headroom.js` (`GET /savings?range=7d|30d|90d`, `GET /activity`, `GET /output-savings`, `GET /audit-reads`), `client/src/pages/Analytics.tsx` (yeni "Tasarruf" bölümü), `client/src/lib/api.ts`, i18n
- Create: `client/src/components/analytics/SavingsSection.tsx`
- Test: `server/__tests__/headroom-route.test.js` (ek), `client/src/pages/__tests__/Analytics.savings.test.tsx`

**Interfaces:**
- Consumes: Task 4 `headroom_snapshots`.
- Produces: `GET /api/headroom/savings` → `{ totals: { usd, tokens, measuredUsd, projectedUsd, pct }, daily: [{ date, usd, tokens }], breakdown: { cache, compression, toolSearch }, byAgent: [...], byProject: [...] }`. `/output-savings` ve `/audit-reads` motor CLI'sini `execFile` ile çalıştırır (60 sn zaman aşımı, 10 dk önbellek); motor yoksa `{ available: false }`.

- [ ] **Step 1: Failing tests** — rota şekli; motor yokken `{ available: false }` ve 200; istemci bileşeni boş veriyle "Henüz tasarruf yok" metnini gösterir.
- [ ] **Step 2–4:** FAIL → implement → PASS. Grafikler mevcut Analitik grafik bileşenleriyle (yeni bağımlılık yok).
- [ ] **Step 5: Commit** `feat(headroom): Analitik'te tasarruf bölümü`

### Task 6: Durum satırında tasarruf

**Files:**
- Modify: `statusline/statusline.py`, `statusline/README.md`
- Test: `statusline` mevcut test yöntemi; yoksa `server/__tests__/statusline-headroom.test.js` içinde betiği örnek girdiyle çalıştır.

- [ ] **Step 1: Failing test** — `/stats` 200 iken çıktı `↓$<total_saved_usd 2 basamak>` içerir; vekil yokken segment hiç görünmez ve betik 300 ms'den uzun beklemez (zaman aşımı 0.3 sn).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(statusline): vekil çalışıyorsa günlük tasarruf`

### Task 7: Öğrenimler → Öneriler

**Files:**
- Create: `server/lib/headroom/learn.js`
- Modify: `server/lib/suggestions/rules.js` (`ruleHeadroomLearn(learnResults)`), `server/lib/suggestions/inputs.js` (`produce` içine), `server/lib/flows/runner.js` (koşu bitince `learnAfterFlow`), `server/routes/headroom.js` (`POST /learn` `{ project?|all? }`, `POST /learn/apply` `{ id, confirm: true }`)
- Test: `server/__tests__/headroom-learn.test.js`, `server/__tests__/suggestion-rules.test.js` (ek)

**Interfaces:**
- Produces: `learn.dryRun({ project, all, model, execImpl? }): Promise<{ project, recommendations: string[], raw }>`; komut `headroom.cli learn --project <ana depo> [--model <learnModel>]` (`--apply` yok). `learn.apply({ project, model })` → `learn --apply --project <ana depo>` (hedef varsayılan `CLAUDE.local.md`). Ana depo: worktree'den `git rev-parse --path-format=absolute --git-common-dir` üst dizini.

- [ ] **Step 1: Failing tests**
  - Kuru çalıştırma çıktısı (örnek fixture) öneri kartlarına dönüşür; kart kuralı `"headroom-learn"`.
  - Komut argümanlarında `--apply` yok; `learnModel` verilmişse `--model` var.
  - Model bulunamadı hatası (fixture stderr) kart değil `{ skipped: "model-yok" }` üretir; akış koşusu `done` kalır.
  - `apply` `confirm` olmadan 428.
  - Aynı koşu için ikinci kez tetiklenmez.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(headroom): akış sonrası öğrenimler Öneriler'e düşer`

### Task 8: Genel yönlendirme anahtarı

**Files:**
- Create: `server/lib/headroom/global-routing.js`
- Modify: `server/routes/headroom.js` (`POST /routing` `{ on: boolean, confirm: true }`), `server/lib/headroom/savings.js` poller (sağlık sayacı), `HeadroomPanel.tsx`
- Test: `server/__tests__/headroom-global-routing.test.js`

**Interfaces:**
- Consumes: `server/lib/cc-mutate.js` ve `server/lib/codex-config-mutate.js` (mevcut yedekli yazım yolları; uygunsa onları kullan, değilse aynı yedek/atomik yazım kalıbı).
- Produces: `globalRouting.plan(): { writes: [{ file, change }] , conflict: null|{ file, current } }`, `enable({ confirm })`, `disable()`, `state(): "off"|"on"|"foreign"`.

- [ ] **Step 1: Failing tests** (geçici HOME ile)
  - `settings.json`'da `env.ANTHROPIC_BASE_URL` yokken `enable` ekler, `.bak` yazar, yan kayıt `~/.ai-cockpit/headroom-routing.json` oluşur; `disable` yalnız kendi eklediğini siler.
  - Değer zaten `http://127.0.0.1:6767` ise dokunmaz, durum `on` (Headroom.app'ten kalma).
  - Başka bir değer varsa `enable` 409 `conflict` döner, dosya değişmez.
  - `config.toml`'a çitli sağlayıcı bloğu eklenir ve `disable` ile tamamen çıkar (dosya ilk haliyle bayt bayt aynı).
  - Poller 3 ardışık başarısız sağlıktan sonra `disable` çağırır ve olay `headroom_routing_reverted` yazar.
- [ ] **Step 2–4:** FAIL → implement → PASS. OpenCode yapılandırması, yolu kesinleşirse aynı kalıpla; yoksa atlanır ve not edilir.
- [ ] **Step 5: Commit** `feat(headroom): genel yönlendirme anahtarı, yedekli ve geri alınabilir`

### Task 9: Eklentiler ekranı

**Files:**
- Create: `server/lib/headroom/addons.js`, `client/src/components/settings/AddonsPanel.tsx`
- Modify: `server/routes/headroom.js` (`GET /addons`, `POST /addons/:id/install` `{ confirm: true }`), `Settings.tsx`, i18n
- Test: `server/__tests__/headroom-addons.test.js`

**Interfaces:**
- Produces: `addons.list(): Promise<Addon[]>` with `Addon = { id, name, installed, version|null, how: { kind: "brew"|"plugin"|"mcp"|"pip", command: string[] }, sizeHint|null }` for ids `rtk, markitdown, serena, codebase-memory, context7, ponytail, caveman, chisle`, plus `mcpHeadroom` (Claude MCP listesinde `headroom` var mı) ve `rtkHook` (`~/.claude/settings.json` PreToolUse'da rtk var mı). `addons.install(id, { confirm, execImpl? })`.

- [ ] **Step 1: Failing tests**
  - Algılama: `which` ve `claude mcp list` / eklenti dizini fixture'larıyla doğru `installed`.
  - `install` `confirm` yoksa 428 ve `{ command, sizeHint }` döner, `execImpl` çağrılmaz.
  - Bilinmeyen `id` 404.
- [ ] **Step 2–4:** FAIL → implement → PASS. Kurulum komutları her aracın resmi yolu; Headroom.app'in `tool_manager.rs` listesindeki kaynaklarla karşılaştır (kod kopyalanmaz).
- [ ] **Step 5: Commit** `feat(headroom): eklenti durumu ve onaylı kurulum`

### Task 10: CLI, MCP, belgeler

**Files:**
- Create: `cli/commands/headroom.js`
- Modify: `cli/` kayıt yeri, `mcp/` araç listesi, `docs/CLI.md`, `README-EN.md` ve tüm yerel kılavuzlar, `openapi.yaml`
- Test: `server/__tests__/ccam-cli-framework.test.js` (otomatik), `server/__tests__/headroom-cli.test.js`

- [ ] **Step 1: Failing test** — `ccam headroom status --json` rota yanıtını aynen basar; alt komutlar `status|start|stop|routing <on|off>|savings|learn|addons`; hiçbir alt seçenek `--json/--format/--server/--token/--no-color` adını kullanmaz.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm run mcp:typecheck && npm run mcp:build`; `bash .claude/skills/i18n-parity/scripts/i18n-audit.sh` temiz.
- [ ] **Step 5: Commit** `feat(headroom): ccam ve MCP komutları; belgeler`

### Son doğrulama

- [ ] `npm run verify` tam geçer.
- [ ] Gerçek deneme (kullanıcıyla): Headroom.app kapatılır → Ayarlar'dan Başlat (onay) → bir akış koşusu → Analitik'te tasarruf ve koşu satırında kazanç görünür → vekil `kill` edilir, launchd yeniden başlatır → Headroom.app yeniden açılırsa kokpit geri çekilir.
- [ ] `bin/ai-cockpit restart` kullanıcı onayıyla.
