# D2 Modeller ve Hesaplar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kokpite "Modeller ve hesaplar" kaydını, ccr (claude-code-router) kurulum/yapılandırma/izleme/kayıt okumayı, Ollama ve LM Studio keşfini ve repo veri etiketinin ajan seçiminde uygulanmasını eklemek. Merkez gerekmez.

**Architecture:** Dört yeni sunucu modülü, hepsi saf mantık + ince Express rotası: `server/lib/model-registry.js` (hesap kaydı, `~/.ai-cockpit/models.json`), `server/lib/local-models.js` (Ollama/LM Studio keşfi), `server/lib/ccr.js` (kurulum önizleme, durum, config üretimi, kayıt okuma), `server/lib/repo-label.js` (veri etiketi + izin kuralı). Mevcut `server/lib/subscriptions.js` `list()` abonelik hesaplarının kaynağı olarak kullanılır; mevcut `usage-limits.js` değişmez. `server/routes/run.js` POST `/` etiket kuralını uygular. Arayüz yeni `client/src/pages/Models.tsx` sayfası; kodlamadan önce taslak onayı alınır.

**Tech Stack:** Node >=22.22 (CommonJS), Express 4, `node:sqlite` (yalnız `server/compat-sqlite.js` sarmalayıcısı, `readonly: true`), testler `node:test` (sunucu) ve vitest (istemci), React 19 + i18next. Yeni bağımlılık yok.

**Spec:** `docs/superpowers/specs/2026-11-04-dagitik-vibe-coding-design.md` (Aşamalar tablosu D2 satırı; Kararlar, Fable'ın kararları 4 ve 14; "Kaçınılacaklar"; "Model, hesap ve yönlendirme"; "Builder'a bırakılanlar": ccr config üretim şablonu ve kayıt ayrıştırıcısı, repo veri etiketinin saklandığı yer)

## Global Constraints

- Lisans GPL-3.0; yeni dosya başlıklarında `@author Caglar Ulkuderner`. Kokpitin dışındaki projelerin adı hiçbir yerde geçmez.
- Commit mesajlarında Claude/AI imzası, `Co-Authored-By` satırı yok.
- Yeni bağımlılık yok. Dış komutlar yalnız `execFile` ile argüman dizisiyle (kabuk yok). Yollar `path.join`, ev dizini `os.homedir()`; kokpit verisi `process.env.AI_COCKPIT_HOME || ~/.ai-cockpit` (community.js ve plan.js ile aynı desen).
- Abonelik OAuth belirteci hiçbir geçitten geçmez (karar 4): abonelik hesapları ccr config'ine, havuza ve `models.json` içindeki herhangi bir anahtar alanına giremez. Bu kural sunucuda zorlanır, arayüz yalnız yansıtır.
- API anahtarı değeri kokpitin hiçbir dosyasında tutulmaz: kayıt yalnız ortam değişkeni adını (`key_env`) saklar. Değer hiç okunmaz: ccr config'ine yalnız ortam değişkeni başvurusu (`$AD`) yazılır (karar D2-7, `docs/superpowers/decisions/2026-12-06-d2-d5-fable-kararlari.md`).
- İstek içeriği (gövde) ccr kayıtlarında makinede kalır; kokpit yalnız özet alanlarını (sağlayıcı, model, token, maliyet, durum, süre) okur ve döndürür (karar 14).
- Dışarıya yazan veya makineyi değiştiren her işlem (`npm install -g`, ccr config dosyası yazma) önce önizlenir, kullanıcı onaylayınca çalışır; mevcut `prPreview`/`openPr` deseni.
- Arayüz metinleri i18n anahtarı; `tr` asıl dil, `en` İngilizce, `vi/zh/ko/es` İngilizce metinle (anahtar eşitliği testi var). Düz metin yok.
- Sunucu ve istemci testleri her görev sonunda yeşil: `node --test server/__tests__/*.test.js` ve `cd client && npx tsc --noEmit -p . && npx vitest run`.
- Arayüz kodu yazılmadan önce ekran taslağı kullanıcı onayına sunulur (Task 6).
- Kokpit `ccr` komutunu kendisi çalıştırmaz; tek istisna kullanıcının onayladığı kurulum (`npm install -g`) ve kullanıcının açıkça verdiği "başlat" eylemidir. Durum, sürüm ve kayıt okuma dosya/TCP ile yapılır.

**Dışarıdan doğrulananlar (6 Aralık 2026, context7 + yerel makine):**
- ccr paketi `@musistudio/claude-code-router`, kurulum `npm install -g @musistudio/claude-code-router` (musistudio/claude-code-router `packages/cli/README.md`). Bu makinede 3.1.3 kurulu (`npm ls -g`).
- **Spec'ten sapma (etiket yeri):** spec `.ai-cockpit/repo.json` önerdi; ajanın yazabildiği worktree içinde durduğu için etiket kokpitin `models.json` dosyasına taşındı (anahtar: ana repo kökü).
- **Spec'ten sapma:** ccr 3.x yapılandırmayı `~/.claude-code-router/config.sqlite` içinde tutar; `config.json` yalnız SQLite yoksa bir kez içe aktarılan göç kaynağıdır, sonradan düzenlemek etki etmez; canlı SQLite dosyası düzenlenmez ve kopyalanmaz (`docs/.../configuration/configuration-file.md`, `guides/install.md`, `guides/cli.md`). Bu yüzden D2 config'i yalnız `config.sqlite` yokken `config.json` olarak yazar; varsa önizleme verir ve ccr arayüzünde içe aktarma yolunu gösterir (Task 4).
- Config alanları: `HOST` (varsayılan `127.0.0.1`), `PORT` (varsayılan `3456`), `APIKEY`, `Providers[]` (`name`, `api_base_url`, `api_key`, `models: string[]`, `type`, `enabled`), `Router` (`packages/core/src/config/default-config.ts`, `config.ts`). Yönetim servisi ayrı bağlantı noktasında (`ccr start` varsayılanı 3458), ağ geçidi 3456.
- İstek kayıtları: `~/.claude-code-router/app-data/request-logs.sqlite`, yalnız içinde bulunulan günün kayıtları tutulur; kayıt alanları: istek zamanı, istek kimliği, istemci, istenen model, çözülen sağlayıcı ve model, durum kodu, süre, token, maliyet tahmini, gövdeler, hatalar (`guides/observability.md`; dosya adı Docker README dizin şemasından). Kayıt tablosunun sütun adları doğrulanamadı (Açık madde 1).
- Ollama: `GET /api/tags` -> `models[]` (`name`, `model`, `size`, `digest`, `details.parameter_size`, `details.quantization_level`); `GET /api/ps` -> `models[]` (`name`, `size`, `size_vram`, `expires_at`, `context_length`); varsayılan `http://localhost:11434` (ollama/ollama `docs/api.md`, `api/types.go`).
- LM Studio: `GET /v1/models` -> `{data:[{id, object, owned_by}]}`, `http://localhost:1234`; Just-In-Time yükleme açıksa yalnız yüklüleri değil indirilmiş tüm modelleri listeler; `GET /api/v0/models` yüklü ve indirilmiş modelleri listeler (lmstudio-ai/docs `3_openai-compat/models.md`, `0_core/headless.md`, `2_rest/endpoints.mdx`). Bellek kullanımı alanı doğrulanamadı (Açık madde 2).

## Kapsam dışı (bilerek)

- Claude Code'un oturum başına ccr'den geçirilmesi: ccr 3.x ajanı ortam değişkeniyle değil "profil" ile açar (`ccr <profil> cli|app`, `ccr --help` ile görüldü); profil biçimi doğrulanmadı. Bu planda `run-spawner.js` değişmez (Açık madde 3).
- Havuz ayrıntıları (kişi başı sanal anahtar, LiteLLM): Y6. Burada yalnız "havuza eklenebilir" işareti ve API anahtarı hesaplarının config'e yazılması var.
- Öneri kuralları (limit eşikleri): D5. Gözden geçiren ajan: D4. Iş isteği: D3.
- ccr kayıtlarının merkeze gönderimi: M-aşamaları.

## Review Focus

1. ccr `config.sqlite` zaten varken config üretimi: dosya yazılmaz, canlı SQLite'a dokunulmaz, önizleme döner. Test: Task 4.
2. Abonelik hesabı havuza, `Providers` listesine ya da herhangi bir anahtar alanına girmeye çalışır (istemci atlansa bile): sunucu 400 verir. Test: Task 1 ve Task 4.
3. Ollama/LM Studio kapalı, yavaş ya da bozuk JSON döner: sayfa hata vermez, `running: false`, 2 saniyede vazgeçer. Test: Task 2.
4. "Yalnız yerel model" repoda Claude/Codex/Cursor/Gemini çalıştırma isteği: 403, çalıştırıcı çağrılmaz; etiket kaydı bozuk ya da yok: varsayılan "yalnız yerel". Test: Task 3.
4b. Etiketli reponun görev worktree'sinde ajan ya da PR repodaki dosyayı değiştirerek etiketi çeviremez; worktree ana repoyla aynı etiketi alır. Test: Task 3.
5. `request-logs.sqlite` yok, kilitli ya da beklenmeyen şemada: boş liste ve `note`, kayıt gövdesi hiçbir koşulda dönmez. Test: Task 5.

---

### Task 1: Modeller ve hesaplar kaydı

**Files:**
- Create: `server/lib/model-registry.js`, `server/routes/models.js`
- Modify: `server/index.js` (`app.use("/api/models", require("./routes/models"))`, `/api/limits` satırının yanına)
- Test: `server/__tests__/model-registry.test.js`

**Interfaces:**
- Consumes: `require("./subscriptions").list() -> { items: [{ provider, name, plan, windows, ... }] }`.
- Produces:
  - `type Account = { id: string, provider: string, account: string, type: "subscription"|"api_key"|"local", limit_source: "claude-limits"|"codex-rollout"|"none"|"manual", key_env?: string, base_url?: string, pool: boolean, scope: "this-machine-own-tool"|null }`
  - `listAccounts() -> Account[]` (abonelikler `subscriptions.list()` ile otomatik eklenir: `id: "sub:<provider>"`, `pool: false`, `scope: "this-machine-own-tool"`; limit kaynağı claude için `claude-limits`, codex için `codex-rollout`, diğerleri `none`)
  - `addAccount(input) -> Account`: yalnız `api_key` ve `local` eklenir; `api_key` için `key_env` zorunlu ve `/^[A-Z][A-Z0-9_]{1,63}$/` ile doğrulanır (değer değil ad); `type: "subscription"` ya da `key`/`token`/`api_key` değer alanı varsa `400`.
  - `setPool(id, pool: boolean) -> Account`: `type !== "api_key"` iken `pool: true` için `400 "Abonelik hesapları havuza eklenemez"`.
  - `removeAccount(id) -> void` (abonelik girdileri silinemez, `400`).
  - Hata biçimi `Object.assign(new Error(msg), { status })` (community.js `fail` deseni).
  - Rotalar: `GET /api/models/accounts`, `POST /api/models/accounts`, `PUT /api/models/accounts/:id/pool` (`{pool}`), `DELETE /api/models/accounts/:id`. Yanıtlar `key_env` adını döner, değeri asla.

- [ ] **Step 1: Write the failing test** (`model-registry.test.js`, `AI_COCKPIT_HOME` geçici dizine)

```js
test("subscription accounts are listed, tagged and cannot join a pool", () => {
  const reg = require("../lib/model-registry");
  const sub = reg.listAccounts().find((a) => a.type === "subscription");
  if (sub) {
    assert.equal(sub.pool, false);
    assert.equal(sub.scope, "this-machine-own-tool");
    assert.throws(() => reg.setPool(sub.id, true), (e) => e.status === 400);
    assert.throws(() => reg.removeAccount(sub.id), (e) => e.status === 400);
  }
});
test("api key accounts store the env var name, never a value", () => {
  const a = reg.addAccount({ provider: "openrouter", account: "sirket", type: "api_key", key_env: "OPENROUTER_API_KEY" });
  assert.equal(a.key_env, "OPENROUTER_API_KEY");
  assert.ok(!JSON.stringify(fs.readFileSync(modelsFile, "utf8")).includes("sk-"));
  assert.throws(() => reg.addAccount({ provider: "x", account: "y", type: "api_key", key_env: "sk-abc123" }), (e) => e.status === 400);
  assert.throws(() => reg.addAccount({ provider: "x", account: "y", type: "api_key", key_env: "A_KEY", token: "t" }), (e) => e.status === 400);
  assert.throws(() => reg.addAccount({ provider: "claude", account: "me", type: "subscription" }), (e) => e.status === 400);
  assert.equal(reg.setPool(a.id, true).pool, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/model-registry.test.js`
Expected: FAIL, `Cannot find module '../lib/model-registry'`

- [ ] **Step 3: Implement `listAccounts`, `addAccount`, `setPool`, `removeAccount` in `server/lib/model-registry.js` and the router**

Saklama `models.json` (`{ accounts: [...] }`), yazma plan.js `writeState` gibi geçici dosya + `renameSync`, dosya kipi `0600`. Abonelik girdileri diske yazılmaz, her okumada türetilir. Router da `PUT .../pool` ve `POST` hatalarını `{ error: { code, message } }` ile döner (run.js biçimi).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/model-registry.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/model-registry.js server/routes/models.js server/index.js server/__tests__/model-registry.test.js
git commit -m "feat(models): accounts registry, subscriptions cannot join a pool"
```

### Task 2: Ollama ve LM Studio keşfi

**Files:**
- Create: `server/lib/local-models.js`
- Modify: `server/routes/models.js` (`GET /api/models/local`)
- Test: `server/__tests__/local-models.test.js`

**Interfaces:**
- Consumes: Task 1 hesaplarından `type: "local"` olanların `base_url` değeri (verilmezse varsayılanlar).
- Produces:
  - `discoverOllama(baseUrl = "http://127.0.0.1:11434", timeoutMs = 2000) -> Promise<{ running: boolean, models: { name, size, parameter_size, quantization, loaded: boolean, size_vram: number|null, expires_at: string|null, context_length: number|null }[] }>` (`/api/tags` + `/api/ps` birleştirilir; `loaded` ps'te adı geçenler)
  - `discoverLmStudio(baseUrl = "http://127.0.0.1:1234", timeoutMs = 2000) -> Promise<{ running: boolean, jit_all_listed: true, models: { id: string, loaded: boolean|null }[] }>` (`/v1/models`; `loaded` yalnız `/api/v0/models` yanıtında alan varsa dolar, yoksa `null`)
  - `discoverAll() -> Promise<{ ollama, lmstudio }>`
  - Hiçbir koşulda fırlatmaz; ağ hatası, zaman aşımı ve bozuk JSON `{ running: false, models: [] }` döner. Yalnız `127.0.0.1`/`localhost`/`[::1]` adreslerine bağlanır (`base_url` başka konak ise reddedilir, SSRF önlemi).

- [ ] **Step 1: Write the failing test** (`http.createServer` ile sahte Ollama ve LM Studio)

```js
test("ollama: tags merged with ps, loaded flag and vram", async () => {
  const r = await discoverOllama(fakeUrl);
  assert.equal(r.running, true);
  const q = r.models.find((m) => m.name === "qwen3.6:latest");
  assert.equal(q.loaded, true);
  assert.equal(q.size_vram, 5137025024);
});
test("closed port, bad json and slow server never throw", async () => {
  assert.deepEqual(await discoverOllama("http://127.0.0.1:1"), { running: false, models: [] });
  assert.equal((await discoverOllama(badJsonUrl)).running, false);
  const t0 = Date.now();
  await discoverOllama(slowUrl, 300);
  assert.ok(Date.now() - t0 < 1500);
});
test("non-loopback base url is refused", async () => {
  assert.equal((await discoverOllama("http://10.0.0.5:11434")).running, false);
});
test("lm studio: v1/models ids", async () => {
  const r = await discoverLmStudio(lmUrl);
  assert.deepEqual(r.models.map((m) => m.id), ["model-id"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/local-models.test.js`
Expected: FAIL, `Cannot find module '../lib/local-models'`

- [ ] **Step 3: Implement the three functions in `server/lib/local-models.js`**

Yerleşik `fetch` + `AbortSignal.timeout(timeoutMs)`; konak denetimi `new URL(baseUrl).hostname` ile. Rota `discoverAll()` döner.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/local-models.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/local-models.js server/routes/models.js server/__tests__/local-models.test.js
git commit -m "feat(models): discover Ollama and LM Studio models"
```

### Task 3: Repo veri etiketi ve ajan seçiminde uygulama

**Files:**
- Create: `server/lib/repo-label.js` (etiket `models.json` içinde `labels`)
- Modify: `server/routes/run.js` (POST `/`, `provider` ve `cwd` çözüldükten sonra, `spawnerFor(provider).spawnRun` öncesi; satır ~436-448), `server/routes/models.js` (`GET/PUT /api/models/repo-label?cwd=` (PUT yalnız `sameOriginGuard` arkasında; yanıt `hint` alanını da döner))
- Test: `server/__tests__/repo-label.test.js`

**Interfaces:**
- Consumes: `run.js` içindeki `sanitiseCwd(input)` ve `providerOf(value)`.
- Produces:
  - `type Label = "cloud-ok" | "local-only"`
  - `repoKey(cwd: string) -> string`: git deposunda `git rev-parse --path-format=absolute --git-common-dir` (execFile, `cwd` içinde) çıktısının `dirname` değeri (ana repo kökü; tüm worktree'ler aynı anahtarı alır); git değilse `fs.realpathSync(cwd)`.
  - `getLabel(cwd: string) -> { label: Label, explicit: boolean, hint: Label|null }`: etiket yalnız kokpitin kendi `~/.ai-cockpit/models.json` dosyasındaki `labels[repoKey]` değerinden okunur (agent'ın yazabildiği ağaçta durmaz). Kayıt yok, bozuk ya da geçersiz: `{ label: "local-only", explicit: false }` (spec karar 14 varsayılanı). Repoda `.ai-cockpit/repo.json` varsa yalnız `hint` olarak gösterilir, hiçbir koşulda güvenilmez ya da uygulanmaz.
  - `setLabel(cwd, label) -> { label, explicit: true }` (`labels[repoKey(cwd)]` yazar; yalnız kokpit rotası çağırır, ajan çalıştırıcıları bu dosyaya yazmaz).
  - `CLOUD_AGENTS = new Set(["claude","codex","cursor","gemini"])`
  - `agentAllowed(label: Label, provider: string) -> boolean`: `local-only` iken bulut ajanları `false`.
  - `routeAllowed(label: Label, route: { kind: "local"|"cloud" }) -> boolean` (Task 4 kullanır).
  - `enforceLabel(cwd, provider) -> void`: izinli değilse `Object.assign(new Error("Bu repo yalnız yerel model etiketli"), { status: 403, code: "ELABEL" })` fırlatır. Zorlama genel ayarı `models.json` içinde `settings.enforceUnlabeled` (aynı `models.json`, varsayılan `false`): açık etiketi olan repoya her zaman uygulanır; etiketsiz repoya yalnız bu ayar `true` ise (Açık madde 4).

- [ ] **Step 1: Write the failing test**

```js
test("default is local-only, explicit cloud-ok is read from the cockpit store", () => {
  assert.equal(getLabel(tmpRepo).label, "local-only");
  setLabel(tmpRepo, "cloud-ok");
  assert.deepEqual(getLabel(tmpRepo), { label: "cloud-ok", explicit: true, hint: null });
  fs.writeFileSync(modelsFile, "{bozuk");
  assert.equal(getLabel(tmpRepo).label, "local-only");
});
test("worktree inherits the label; files inside the worktree cannot change it", () => {
  setLabel(tmpRepo, "local-only");
  git(tmpRepo, ["worktree", "add", wt, "-b", "task/1-x"]);
  assert.equal(repoKey(wt), repoKey(tmpRepo));
  assert.equal(getLabel(wt).label, "local-only");
  fs.mkdirSync(path.join(wt, ".ai-cockpit"), { recursive: true });
  fs.writeFileSync(path.join(wt, ".ai-cockpit/repo.json"), '{"label":"cloud-ok"}');
  const r = getLabel(wt);
  assert.equal(r.label, "local-only");
  assert.equal(r.hint, "cloud-ok");
  assert.throws(() => enforceLabel(wt, "claude"), (e) => e.status === 403);
});
test("cloud agents are refused in a local-only repo, not in cloud-ok", () => {
  setLabel(tmpRepo, "local-only");
  for (const p of ["claude", "codex", "cursor", "gemini"]) {
    assert.throws(() => enforceLabel(tmpRepo, p), (e) => e.status === 403 && e.code === "ELABEL");
  }
  setLabel(tmpRepo, "cloud-ok");
  assert.doesNotThrow(() => enforceLabel(tmpRepo, "claude"));
});
test("unlabeled repo is enforced only when the setting is on", () => {
  assert.doesNotThrow(() => enforceLabel(freshRepo, "claude"));
  withSetting({ enforceUnlabeled: true }, () =>
    assert.throws(() => enforceLabel(freshRepo, "claude"), (e) => e.status === 403));
});
```

`run.js` için ek test (`server/__tests__/run-label.test.js`, mevcut run rotası testlerinin sahte çalıştırıcı desenine göre): "yalnız yerel" repoda `POST /api/run {provider:"claude", cwd}` 403 ve `ELABEL` döner, `spawnRun` çağrılmaz.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/repo-label.test.js server/__tests__/run-label.test.js`
Expected: FAIL, `Cannot find module '../lib/repo-label'`

- [ ] **Step 3: Implement `getLabel`, `setLabel`, `agentAllowed`, `routeAllowed`, `enforceLabel` in `server/lib/repo-label.js`; call `enforceLabel(cwd, provider)` in `run.js` POST `/` inside the existing try block (hata `err.code` "E" ile başladığı için mevcut 400 dalına düşer; `err.status` varsa onu kullanacak şekilde tek satırlık düzeltme)**

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/repo-label.test.js server/__tests__/run-label.test.js && node --test server/__tests__/*.test.js`
Expected: PASS (mevcut run testleri bozulmaz)

- [ ] **Step 5: Commit**

```bash
git add server/lib/repo-label.js server/routes/run.js server/routes/models.js server/__tests__/repo-label.test.js server/__tests__/run-label.test.js
git commit -m "feat(models): per-repo data label enforced in agent choice"
```

### Task 4: ccr kurulum önizleme, durum ve config üretimi

**Files:**
- Create: `server/lib/ccr.js`
- Modify: `server/routes/models.js` (`/api/ccr/...` altında ayrı bir `Router` dışa aktarılır; `server/index.js` `app.use("/api/ccr", ...)`)
- Test: `server/__tests__/ccr.test.js`

**Interfaces:**
- Consumes: Task 1 `listAccounts()`; Task 2 `discoverAll()`; Task 3 `routeAllowed`, `getLabel`.
- Produces:
  - `ccrDir() -> string` (`CCR_HOME` env geçersiz kılar, yoksa `path.join(os.homedir(), ".claude-code-router")`; Windows'ta `%APPDATA%\claude-code-router`)
  - `installPreview() -> { command: ["npm","install","-g","@musistudio/claude-code-router"], installed: boolean, version: string|null }`: kurulu mu `PATH` taranarak, sürüm kurulu paketin `package.json` dosyasından okunur. **`ccr` komutu hiç çalıştırılmaz**: bu geliştirme sırasında `ccr version` çağrısının `~/.claude-code-router/config.sqlite` oluşturduğu görüldü.
  - `installRun() -> Promise<{ ok: boolean, output: string }>`: yalnız rota `{ confirm: true }` alırsa; `execFile("npm", ["install","-g","@musistudio/claude-code-router"])`.
  - `status() -> Promise<{ installed, version, gateway: { host: "127.0.0.1", port: 3456, up: boolean }, hasSqlite: boolean, dir }>`: ağ geçidi 3456'ya TCP bağlantı denemesiyle (1 saniye), HTTP sağlık ucu doğrulanmadığı için TCP.
  - `buildConfig({ accounts, local, label, env = process.env }) -> { config: object, redacted: object, skipped: { id, reason }[] }`: `HOST: "127.0.0.1"`, `PORT: 3456`, `APIKEY: ""`; `Providers`: her `api_key` hesabı için `{ name, api_base_url, api_key: "$" + key_env, models: [], type: "openai_chat_completions" }` (değer okunmaz, karar D2-7; değişken ortamda tanımsızsa hesap yine yazılır ve `skipped`'e değil `warnings`'e `"key_env tanımsız"` düşer); Ollama keşfedildiyse `{ name: "ollama", api_base_url: "http://127.0.0.1:11434/v1", api_key: "ollama", models: [...ad], type: "openai_chat_completions" }`, LM Studio için `name: "lmstudio"`, `http://127.0.0.1:1234/v1`; `Router` yazılmaz (karar D2-5: 3.x'te `Router.default` yok). `redacted` `config` ile aynıdır (içinde değer yok); alan geriye dönük ad olarak kalır. Ollama `:cloud`/`-cloud` etiketli modeller yerel sağlayıcının `models` listesine girmez (karar D2-9). `label === "local-only"` iken `routeAllowed` yüzünden bulut sağlayıcıları (`api_key` hesapları) `skipped`'e `"yalnız yerel etiket"` ile gider. Abonelik hesabı her durumda `skipped`'e `"abonelik belirteci geçitten geçmez"` ile gider ve config'e girmez.
  - `writeConfig(built) -> { written: boolean, reason?: "sqlite-exists", path: string }`: `config.sqlite` varsa yazmaz (`reason: "sqlite-exists"`); yoksa `config.json` dosyasını `0600` kipiyle geçici dosya + `renameSync` ile yazar.
  - Rotalar: `GET /api/ccr/status`, `GET /api/ccr/install/preview`, `POST /api/ccr/install` (`{confirm:true}`), `POST /api/ccr/config/preview` (`{ cwd }` etiket için; `redacted` + `skipped` + `writable: !hasSqlite` döner), `POST /api/ccr/config` (`{ confirm:true, cwd }`; yalnız `writable` ise yazar).

- [x] **Step 0 (yapıldı, karar D2-5: `Router` ve `credentials` yazılmaz):** ~~ccr `Providers[].credentials` ve `Router.default` alanlarının güncel biçimini doğrula** (context7 `/musistudio/claude-code-router`, `packages/core/src/config/config.ts` `parseProviderCredentials`). Doğrulanamazsa `Router` ve havuz için `credentials` yazılmaz; plan notuna Açık madde 5 olarak eklenir. Havuz üyeleri (`pool: true`) bu durumda ayrı sağlayıcı olarak (`<ad>-2`) yazılır.~~

- [ ] **Step 1: Write the failing test**

```js
test("config never contains subscription accounts and hides keys in redacted", () => {
  const accounts = [
    { id: "sub:claude", type: "subscription", provider: "claude", pool: false },
    { id: "a1", type: "api_key", provider: "openrouter", key_env: "OPENROUTER_API_KEY", base_url: "https://openrouter.ai/api/v1", pool: false },
  ];
  const b = buildConfig({ accounts, local: ollamaOnly, label: "cloud-ok", env: { OPENROUTER_API_KEY: "sk-test-1" } });
  assert.equal(b.config.Providers.find((p) => p.name === "openrouter").api_key, "$OPENROUTER_API_KEY");
  assert.ok(!JSON.stringify(b).includes("sk-test-1"));
  assert.ok(!JSON.stringify(b.config).includes("claude"));
  assert.ok(b.skipped.some((s) => s.id === "sub:claude"));
  assert.equal(b.config.HOST, "127.0.0.1");
});
test("local-only label drops cloud providers", () => {
  const b = buildConfig({ accounts, local: ollamaOnly, label: "local-only", env });
  assert.deepEqual(b.config.Providers.map((p) => p.name), ["ollama"]);
});
test("missing env var keeps the account and adds a warning", () => { /* warnings: key_env tanımsız */ });
test("writeConfig refuses when config.sqlite exists, writes 0600 otherwise", () => {
  fs.writeFileSync(path.join(ccrHome, "config.sqlite"), "");
  assert.equal(writeConfig(built).written, false);
  fs.rmSync(path.join(ccrHome, "config.sqlite"));
  assert.equal(writeConfig(built).written, true);
  assert.equal(fs.statSync(path.join(ccrHome, "config.json")).mode & 0o777, 0o600);
});
test("install preview never executes ccr", () => { /* sahte PATH: ccr betiği iz dosyası yazar; preview sonrası iz yok */ });
test("status: gateway down when nothing listens", async () => { /* up: false */ });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/ccr.test.js`
Expected: FAIL, `Cannot find module '../lib/ccr'`

- [ ] **Step 3: Implement `ccrDir`, `installPreview`, `installRun`, `status`, `buildConfig`, `writeConfig` in `server/lib/ccr.js` and the `/api/ccr` router**

Anahtar değeri hiçbir yerde okunmaz; `env` yalnız değişkenin tanımlı olup olmadığına bakmak için kullanılır. Günlüklere (`console`) config yazılmaz.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/ccr.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/ccr.js server/routes/models.js server/index.js server/__tests__/ccr.test.js
git commit -m "feat(ccr): install preview, status and config generation"
```

### Task 5: ccr istek kayıtlarını oku

**Files:**
- Modify: `server/lib/ccr.js` (`readRequestLogs`), `server/routes/models.js` (`GET /api/ccr/logs?limit=`)
- Test: `server/__tests__/ccr-logs.test.js`

**Interfaces:**
- Consumes: `ccrDir()` (Task 4); `server/compat-sqlite.js` `Database(path, { readonly: true, fileMustExist: true })`.
- Produces:
  - `readRequestLogs({ limit = 200 } = {}) -> { items: { at: string|null, provider: string|null, model: string|null, status: number|null, duration_ms: number|null, input_tokens: number|null, output_tokens: number|null, cost_usd: number|null }[], note: null|"no-log-file"|"unknown-schema"|"unreadable" }`
  - Dosya `<ccrDir>/app-data/request-logs.sqlite`. Tablo ve sütunlar çalışma zamanında `sqlite_master` ve `PRAGMA table_info` ile bulunur; sütun adı eşleme tablosu (`provider` <- `resolved_provider|provider`, `model` <- `resolved_model|model`, `status` <- `status_code|status`, ...) tek yerde tanımlı. Gövde, istek/yanıt ve hata metni sütunları hiçbir zaman seçilmez (`SELECT` açık sütun listesiyle). Beklenen sütunlardan hiçbiri yoksa `{ items: [], note: "unknown-schema" }`. Hiçbir koşulda fırlatmaz, dosyayı yazmaz, kopyalamaz.
  - Kokpit tarafı okuma tek modülde toplanır; ccr sürümü değişirse yalnız eşleme tablosu güncellenir.

- [ ] **Step 1: Write the failing test** (geçici `app-data/request-logs.sqlite`, `compat-sqlite` ile oluşturulmuş; tablo adı `request_logs`, sütunlar eşleme tablosundaki ilk adaylar, ayrıca `request_body`, `response_body`, `error` sütunları)

```js
test("returns summary fields only, never bodies", () => {
  const r = readRequestLogs({ limit: 10 });
  assert.equal(r.note, null);
  assert.equal(r.items[0].provider, "ollama");
  assert.equal(r.items[0].input_tokens, 120);
  assert.ok(!JSON.stringify(r).includes("gizli istek gövdesi"));
});
test("no file, unknown schema and locked file give empty items with a note", () => {
  assert.deepEqual(readRequestLogs(), { items: [], note: "no-log-file" });
  /* bilinmeyen tablo -> "unknown-schema"; bozuk dosya -> "unreadable" */
});
test("never writes: file bytes unchanged after read", () => { /* sha256 önce/sonra */ });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/ccr-logs.test.js`
Expected: FAIL, `readRequestLogs is not a function`

- [ ] **Step 3: Implement `readRequestLogs` in `server/lib/ccr.js` and the `GET /api/ccr/logs` route**

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/ccr-logs.test.js && node --test server/__tests__/*.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/ccr.js server/routes/models.js server/__tests__/ccr-logs.test.js
git commit -m "feat(ccr): read request log summaries read-only"
```

### Task 6: Arayüz taslağı ve onay (kod yok)

**Files:**
- Create: `docs/superpowers/specs/2026-12-06-d2-modeller-taslak.html`

Taslak, bugünkü sayfaların görsel dilinde (koyu tema, mevcut kart ve rozet biçimleri; `client/src/pages/Community.tsx` ve `Settings.tsx` referans) şu ekranları gösterir:
1. Hesap tablosu: sağlayıcı, hesap, tür rozeti (Abonelik / API anahtarı / Yerel), limit kaynağı, "Yalnız bu makinede, yalnız kendi aracında" etiketi, havuz anahtarı (abonelikte devre dışı, nedenini söyleyen ipucu), API anahtarı ekleme penceresi (yalnız ortam değişkeni adı alanı, "değer kaydedilmez" notu).
2. Yerel modeller: Ollama ve LM Studio kartları (çalışıyor/kapalı, model listesi, yüklü rozeti, bellek çubuğu `size_vram`).
3. ccr kartı: kurulu/değil, ağ geçidi 127.0.0.1:3456 durum noktası, "Kurulum komutunu göster" önizlemesi ve "Onayla ve kur" düğmesi, config önizlemesi (`api_key: ***`), atlananlar ve nedenleri, `config.sqlite` varsa "dosya yazılmaz, ccr arayüzünden içe aktarın" uyarısı.
4. İstek kayıtları tablosu (sağlayıcı, model, token, maliyet, durum, süre), `note` durumlarının boş hali.
5. Repo veri etiketi: klasör seçici + "Bulut serbest / Yalnız yerel model" anahtarı (varsayılan yerel), `enforceUnlabeled` ayarı, repodaki dosyadan gelen "ipucu" rozeti (uygulanmaz).
6. Ajan Çalıştır'da "yalnız yerel" repoda bulut ajanları devre dışı ve nedenini söyleyen şerit.

- [ ] **Step 1: Write the mockup** (statik HTML, gerçek örneklerle, `tr` metinlerle)
- [ ] **Step 2: Onay.** Kullanıcı onayı Fable'a devretti; onay kararlar dosyasına yazılır.
- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-12-06-d2-modeller-taslak.html
git commit -m "docs(design): D2 models and accounts mockup"
```

### Task 7: Arayüz

**Files:**
- Create: `client/src/pages/Models.tsx`
- Modify: `client/src/lib/cockpit.ts` (`ModelAccount`, `LocalModels`, `CcrStatus`, `CcrConfigPreview`, `CcrLogRow`, `RepoLabel` tipleri; `modelsApi`: `accounts()`, `addAccount()`, `setPool()`, `removeAccount()`, `localModels()`, `ccrStatus()`, `ccrInstallPreview()`, `ccrInstall()`, `ccrConfigPreview()`, `ccrConfigWrite()`, `ccrLogs()`, `repoLabel()`, `setRepoLabel()`; `communityConfig` satırının yanındaki `request` yardımcısı kullanılır), `client/src/App.tsx` (`<Route path="models" element={<Models />} />`), kenar çubuğu girdisi (`Layout` içindeki mevcut `plan`/`community` girdileri gibi), `client/src/pages/Run.tsx` (seçili cwd etiketi `local-only` ise bulut sağlayıcı kartlarını devre dışı bırak, şerit göster; sunucunun 403 `ELABEL` yanıtı da gösterilir), `client/src/i18n/locales/{tr,en,vi,zh,ko,es}/cockpit.json` (`models.*` altına)
- Test: `client/src/pages/__tests__/Models.test.tsx`

**Interfaces:**
- Consumes: Task 1-5 rotaları (`/api/models/accounts`, `/api/models/local`, `/api/models/repo-label`, `/api/ccr/*`).
- Produces: onaylı taslağa (Task 6) birebir uyan ekran.

- [ ] **Step 1: Write the failing test**

```tsx
it("disables the pool toggle for subscription accounts with the reason", async () => {
  mockModels({ accounts: [account({ id: "sub:claude", type: "subscription", pool: false })] });
  render(<Models />);
  const toggle = await screen.findByRole("switch", { name: /Havuz/ });
  expect(toggle).toBeDisabled();
  expect(screen.getByText(/Yalnız bu makinede, yalnız kendi aracında/)).toBeInTheDocument();
});
it("never renders an api key value", async () => {
  mockModels({ configPreview: { redacted: { Providers: [{ name: "x", api_key: "***" }] }, skipped: [], writable: true } });
  render(<Models />);
  await screen.findByText(/\*\*\*/);
  expect(document.body.innerHTML).not.toContain("sk-");
});
it("requires explicit approval before install", async () => {
  render(<Models />);
  await userEvent.click(await screen.findByRole("button", { name: /Kurulum komutunu göster/ }));
  expect(screen.getByText(/npm install -g @musistudio\/claude-code-router/)).toBeInTheDocument();
  expect(installSpy).not.toHaveBeenCalled();
});
```

`mockModels` ve `account` yardımcıları `client/src/pages/__tests__/Community.test.tsx` içindeki API taklit desenine göre yazılır. Ek `Run.tsx` testi: "yalnız yerel" etiketli cwd'de Claude kartı devre dışıdır (`Run.defaultCwd.test.tsx` desenine göre).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd client && npx vitest run src/pages/__tests__/Models.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement the screen from the approved mockup**

- [ ] **Step 4: Run all checks**

Run: `cd client && npx tsc --noEmit -p . && npx vitest run && npm run build`
Expected: hepsi yeşil (i18n anahtar eşitliği testi dahil)

- [ ] **Step 5 (karar D2-10: yapılmaz, kullanıcının kokpiti yeniden başlatılmaz):** ~~Kokpiti yeniden başlat ve canlı kontrol et~~

Run: `bin/ai-cockpit restart` (kullanıcı durdurmuşsa sormadan başlatma). Tarayıcıda Modeller sayfası: Ollama kartında `qwen3.6:latest` görünür, ccr durumu kurulu (3.1.3), abonelik hesapları havuza eklenemez. `npm install -g` ve config yazma yalnız kullanıcının onayıyla denenir; mevcut `~/.claude-code-router/config.sqlite` varken "dosya yazılmaz" uyarısı görülür.

- [ ] **Step 6: Commit**

```bash
git add client/src server/index.js
git commit -m "feat(models): models and accounts screen"
```

---

## Açık maddeler (hepsi karara bağlandı: `docs/superpowers/decisions/2026-12-06-d2-d5-fable-kararlari.md`)

1. **ccr istek kaydı tablo ve sütun adları:** `request-logs.sqlite` bu makinede henüz oluşmadı; belgede alan listesi var, sütun adı yok. Task 5 eşleme tablosu ve `unknown-schema` yedeğiyle yazılır; ilk gerçek kayıttan sonra eşleme gerçek adlarla düzeltilir.
2. **LM Studio bellek kullanımı:** `/v1/models` bellek vermez; `/api/v0/models` yanıtında boyut/bellek alanı doğrulanmadı. Ekran yüklü/yüklü değil gösterir, bellek çubuğu yalnız Ollama'da.
3. **Claude Code'un oturum başına ccr'den geçmesi:** ccr 3.x ajanı "profil" (`ccr <profil> cli`) ile açıyor; profil biçimi ve ortam değişkeniyle yönlendirme belgelenmedi. Bu yüzden D2 spawner'a dokunmaz ve "yalnız yerel" repoda yerel model ile ajan başlatma yolu yoktur: Run sayfası yalnız bulut ajanlarını kapatır. Karar: profil tabanlı başlatma D2b olarak mı eklensin?
4. **Etiket varsayılanının sertliği:** spec varsayılanı "yalnız yerel model". Bugünkü tek kullanıcı kurulumunda etiketsiz her repo Claude/Codex çalıştırmayı kaybeder. Öneri: `enforceUnlabeled` varsayılan kapalı gelir, etiket konan repoda zorlama her zaman açıktır; ekip lideri akışı (D3) geldiğinde varsayılan açılır. Kullanıcı "baştan açık" derse tek satırlık varsayılan değişikliği.
5. **ccr `credentials` (anahtar havuzu) ve `Router.default` alan biçimi:** Task 4 Step 0 doğrular; doğrulanamazsa havuz üyeleri ayrı sağlayıcı olarak yazılır.
6. **Mevcut `config.sqlite` varken içe aktarma:** ccr'nin arayüzden `config.json` içe aktarma yolu belgelenmedi; plan yalnız "dosya yazılmaz, ccr arayüzünden elle uygulayın" der. Karar: kokpit ccr yönetim API'sine (3458, belirteç `service.json` içinde) yazsın mı? Önerilmez, doğrulanmadı.
8. **Yan etki:** planı yazarken çalıştırılan `ccr version` `~/.claude-code-router/config.sqlite` ve `app-data/` oluşturdu; bu makinede ccr zaten bu dizini kullanıyor, silmek gerekirse kullanıcı karar verir. Plan ccr'yi bir daha çalıştırmaz.
7. **Anahtarın config'e düz yazılması:** ccr `api_key` değerini dosyada ister; ortam değişkeni enterpolasyonu doğrulanmadı. Dosya `0600` yazılır; kullanıcı "config'e yazma, yalnız önizleme" seçebilir.
