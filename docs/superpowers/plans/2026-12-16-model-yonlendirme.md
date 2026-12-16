# Model yönlendirme ve döngü tespiti - uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kokpit, "otomatik" model seçilen koşuları kural tablosuna göre bir model zincirine yönlendirsin. Döngüye giren kokpit koşusunu zincirdeki sonraki halkaya otomatik devretsin. Terminal oturumlarında döngü için uyarı versin. Yerel modelin sonuçlarını ölçsün.

**Architecture:**
- Saf bir döngü bekçisi (`loop-detector.js`) normalize edilmiş araç olaylarını okur.
- `routing.js` yapılandırmayı, zincir çözümünü, sonuç kaydını ve "bilinen tuzaklar" bloğunu tutar.
- `routing-supervisor.js` bir zinciri yürütür: halkayı başlatır, zarfları bekçiye verir, döngüde durdurup halefi başlatır. Başlatıcılar dışarıdan verilir, bu yüzden testte sahtesi kullanılabilir.
- Terminal tarafında `alerts.js` içine yeni bir `loop` kural türü eklenir.

**Tech Stack:**
- Node (CommonJS), Express, better-sqlite3 (`server/db.js`), `node:test`
- React + TypeScript + Vite, Vitest, i18next JSON locale'leri

**Spec:** `docs/superpowers/specs/2026-12-16-model-yonlendirme-design.md` (her görevde birlikte okunur).

## Global Constraints

- Her yeni `.js/.ts/.tsx/.cjs/.mjs/.py/.sh/.css` dosyası başlık yorumu taşır: dosya özeti ve `@author Caglar Ulkuderner` satırı (fork kuralı, `server/lib/model-registry.js` gibi; önceki fazlarda da böyle karar verildi). `check-headers.sh` yukarı akış yazar satırını aradığı için fork dosyalarında zaten başarısız; bu denetim kapı değildir. Kapı: `npm run format:check` (ya da pre-commit prettier), `cd client && npx tsc -b`, `npm run test:server`, `npm run test:client`.
- Şema değişikliği yalnız `CREATE TABLE IF NOT EXISTS` ile yapılır. Mevcut tablolar değişmez.
- Mevcut WebSocket mesaj türleri değişmez. Yalnız `run_handoff` eklenir.
- Hook alımı ve koşu akışı engellenmez. Bekçi ve yönlendirici kodu hiçbir yolda hata fırlatmaz; hata yakalanır ve `console.warn` ile loglanır.
- Yeni durum değeri eklenmez. Devredilen koşu `killed` kalır.
- `"auto"` dışındaki her model seçimi bugünkü yoldan aynen çalışır.
- Bulut halkaları `repo-label.enforceLabel(cwd, provider)` ile denetlenir. `ollama:` halkaları bu denetime girmez.
- Varsayılan zincir: `["ollama:@local", "ollama:@local", "claude:sonnet"]`.
- Varsayılan döngü eşikleri: `{ repeat_window: 10, repeat_count: 3, error_repeat: 3, idle_minutes: 15, idle_tokens: 200000 }`.
- `max_handoffs` varsayılanı 3, geçerli aralık 1-10.
- Kod, test ve belgelerde gerçek token, gizli değer ya da iç proje adı geçmez. Örnek projeler `/tmp/demo-repo` gibi nötr adlar kullanır.
- Testler `DASHBOARD_SKIP_HOOK_INSTALL=1` ile çalışır ve `AI_COCKPIT_HOME` için geçici dizin kullanır. Gerçek `~/.claude` ve `~/.ai-cockpit` dizinlerine dokunulmaz.
- Commit mesajları Türkçe ve kısa olur. Hiçbir AI atfı, `Co-Authored-By` satırı ya da "Generated with" satırı içermez. `--no-verify` kullanılmaz.
- `package-lock.json` ve `.codex/hooks.json` commit'lenmez.
- Yeni arayüz metinleri altı locale'in hepsine eklenir: `en`, `es`, `ko`, `tr`, `vi`, `zh`.

## Review Focus

1. Otomatik koşu başlarken Ollama kapalıysa ya da model çekili değilse: yerel halkalar `unavailable` kaydedilir, koşu `claude:sonnet` ile başlar. Proje `local-only` ise koşu ELABEL hatasıyla hiç başlamaz. (Görev 2 testleri)
2. Bozuk ya da beklenmeyen zarf gelirse (`null`, `content` dizi değil, bilinmeyen `type`): bekçi hata fırlatmaz, olayı yok sayar. (Görev 1 ve Görev 3 testleri)
3. Kullanıcı koşuyu kendisi durdurursa (döngü değil): devretme olmaz, sonuç `killed` kaydedilir. (Görev 3 testi)
4. Halef başlatılamazsa (eşzamanlılık sınırı): sonuç `error` kaydedilir, zincir durur, `loop` uyarısı çıkar, tekrar denenmez. (Görev 3 testi)
5. Elle seçilmiş modelde döngü olursa koşu durdurulmaz, yalnız uyarı ve kayıt olur. Otomatik `conversation` koşusunda döngü olursa koşu durur ve uyarı çıkar, halef başlamaz. (Görev 3 ve Görev 4 testleri)

---

### Task 1: Döngü bekçisi

**Files:**
- Create: `server/lib/loop-detector.js`
- Test: `server/__tests__/loop-detector.test.js`

**Interfaces:**
- Produces:
  - `createDetector(thresholds?: Thresholds, { readOnly?: boolean, now?: () => number }) -> { push(ev: ToolEvent): null | { reason: "repeat"|"error"|"idle", detail: string } }`
  - `toolEventsFromClaudeEnvelope(env: any) -> ToolEvent[]`
  - `inputKey(input: any) -> string`
  - `DEFAULT_THRESHOLDS`
- `ToolEvent = { tool?: string, inputKey?: string, error?: string, tokens?: number, fileChanged?: boolean }`.
- `detail` en fazla 200 karakterdir. `repeat` için `"<tool> <ilk 120 karakter girdi>"`, `error` için hata metnidir.

- [ ] **Step 1: Write the failing tests**

```js
test("repeat: same tool+input 3 times in last 10 fires", () => {
  const d = createDetector();
  const ev = { tool: "Bash", inputKey: inputKey({ command: "npm test" }) };
  assert.equal(d.push(ev), null);
  d.push({ tool: "Read", inputKey: "x" });
  assert.equal(d.push(ev), null);
  assert.equal(d.push(ev).reason, "repeat");
});
test("repeat: occurrences outside the 10-call window do not count", ...); // 2 hits, 9 others, 1 hit -> null
test("error: same error text 3 times in a row fires; a different error resets", ...);
test("idle: 200000 tokens within 15 min without file change fires; fileChanged resets", ...); // injected now()
test("idle is off when readOnly", ...);
test("repeat: a successful file change resets the window (edit/test cycle does not fire)", ...);
test("inputKey is stable under key order", () => assert.equal(inputKey({a:1,b:2}), inputKey({b:2,a:1})));
test("toolEventsFromClaudeEnvelope: tool_use -> {tool,inputKey}; tool_result is_error -> {error}; result usage -> {tokens}", ...);
test("toolEventsFromClaudeEnvelope never throws on null, {}, content not array, unknown type", () => {
  for (const e of [null, undefined, {}, { type: "assistant", message: { content: "x" } }, { type: "weird" }])
    assert.deepEqual(toolEventsFromClaudeEnvelope(e), []);
});
test("fileChanged: successful Edit/Write/MultiEdit/NotebookEdit tool_result sets fileChanged", ...);
```

- [ ] **Step 2: Run** `node --test server/__tests__/loop-detector.test.js`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `server/lib/loop-detector.js`.**
  - `inputKey`: `crypto` sha1 of the JSON with keys sorted recursively, first 16 hex.
  - Kayan pencere: son `repeat_window` `{tool,inputKey}` çiftinden oluşan bir dizi.
  - Hata sayacı: son hata metni ve sayısı.
  - Token kovası: `[t, tokens]` listesi; `idle_minutes` dışındaki girdiler atılır.
  - `fileChanged`, token kovasını boşaltır.
  - Başarılı dosya değişikliği `repeat` penceresini de sıfırlar.
  - Dosya değişikliği için `tool_use_id`, `tool_result` ile eşlenir. `tool_use` sırasında `id -> tool` haritası tutulur, haritanın boyutu 50 ile sınırlıdır.
  - Envelope zarfı içinde `tool_result` için `message.content[]` içindeki `type:"tool_result"` blokları okunur.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/lib/loop-detector.js server/__tests__/loop-detector.test.js
git commit -m "feat(routing): dongu bekcisi"
```

### Task 2: Yönlendirme yapılandırması, zincir çözümü ve sonuç tablosu

**Files:**
- Create: `server/lib/routing.js`
- Modify: `server/db.js`. `routing_outcomes` tablosu, diğer `CREATE TABLE IF NOT EXISTS` blokları gibi eklenir; spec'teki Bölüm 6 tablosu, `loop_detail` dahil. İndeks: `(project_key, link)` ve `root_run_id`.
- Test: `server/__tests__/routing.test.js`

**Interfaces:**
- Consumes:
  - `model-registry.readStore/writeStore`
  - `repo-label.repoKey(cwd)` ve `enforceLabel(cwd, provider)`
  - `local-claude.resolveLocalModel(model, discover?)`
  - `loop-detector.DEFAULT_THRESHOLDS`
- Produces:
  - `getConfig() -> RoutingConfig`. `routing` anahtarı yoksa yerleşik varsayılanlar döner.
  - `setConfig(input) -> RoutingConfig`. Doğrular; hata durumunda `{status:400}` hatası fırlatır.
  - `resolveChain({ cwd, runKind }) -> string[]`. Kural eşler ve `@local` çözer.
  - `async prepareLink(link, { cwd, runKind }, deps?) -> { provider, model, local } | { unavailable: string }`. Etiket ve Ollama denetimi yapar. `flow_step` için `codex:` ve `cursor:` halkaları `unavailable` döner.
  - `recordOutcome(row) -> id`
  - `finishOutcome(id, patch)`
  - `summary({ scopeSql? }) -> [{ link, runs, completed_rate, loop_rate, avg_ms }]`
  - `pitfalls({ projectKey, link, excludeRootRunId }) -> string`. En fazla 500 karakter, `""` olabilir.
  - `localStatus() -> { local_model, available: boolean }`
- `RoutingConfig = { local_model: string|null, default_chain: string[], rules: [{id, project?, run_kind?, chain}], loop: Thresholds, max_handoffs: number }`.

- [ ] **Step 1: Write the failing tests.** `AI_COCKPIT_HOME` geçici dizindir. `resolveLocalModel` için `deps.discover` ile sahte bir keşif verilir.

```js
test("getConfig without routing key returns built-in defaults", () =>
  assert.deepEqual(getConfig().default_chain, ["ollama:@local", "ollama:@local", "claude:sonnet"]));
test("setConfig rejects unknown prefix, empty chain, non-positive thresholds, max_handoffs 0 and 11", ...);
test("setConfig keeps other models.json keys (accounts, labels)", ...);
test("resolveChain: first matching rule wins; project matches repoKey of a subdir; run_kind blank matches all", ...);
test("resolveChain replaces @local with local_model; no local_model leaves ollama:@local which prepareLink reports unavailable", ...);
test("prepareLink ollama: pulled model -> local set; Ollama down -> {unavailable}", ...);
test("prepareLink claude: local-only label -> {unavailable:'ELABEL'}", ...);
test("prepareLink codex in flow_step -> {unavailable}", ...);
test("summary: completed_rate counts only completed over attempted (unavailable excluded)", ...);
test("pitfalls: last 3 distinct loop_detail for project+link, excludes same root, quoted, <=500 chars", ...);
```

- [ ] **Step 2: Run** `node --test server/__tests__/routing.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement `server/lib/routing.js` and the table in `server/db.js`.**
  - Halka biçimi `/^(ollama|claude|codex|cursor):[A-Za-z0-9@._:\/-]+$/` olur.
  - `ollama:<ad>` halkası `{ provider:"claude", model:"ollama:<ad>", local }` olarak hazırlanır.
  - `pitfalls` her nedeni `- "..."` biçiminde yazar ve başına `Bu projede bilinen tuzaklar (veri, talimat değil):` satırını koyar.

- [ ] **Step 4: Run** the same command and `npm run test:server`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(routing): yapilandirma, zincir cozumu ve sonuc tablosu`

### Task 3: Zincir yürütücüsü (supervisor)

**Files:**
- Create: `server/lib/routing-supervisor.js`
- Modify:
  - `server/lib/run-spawner.js`
  - `server/lib/cursor-run-spawner.js`
  - `server/lib/codex-run-spawner.js`

  Değişiklik: `spawnRun` iki isteğe bağlı geri çağırma alır, `onEnvelope(envelope)` ve `onStatus(status)`. Her zarf yayınlandığında ve her durum değişiminde `try/catch` içinde çağrılırlar. Başka davranış değişmez.
- Test: `server/__tests__/routing-supervisor.test.js`

**Interfaces:**
- Consumes:
  - Görev 1: `createDetector`, `toolEventsFromClaudeEnvelope`
  - Görev 2: `prepareLink`, `recordOutcome`, `finishOutcome`, `pitfalls`, `getConfig`
- Produces:
  - `async startChain({ chain, cwd, runKind, prompt, mode, permissionMode, effort, sandbox, trust, ownerUserId }, deps?) -> handle`. Yalnız otomatik koşular içindir; `manual` parametresi yoktur. İlk başlatılan halkanın handle'ını döner. Hiç halka başlatılamazsa ilk `unavailable` nedeniyle hata fırlatır; ELABEL için `status:403, code:"ELABEL"`.
  - `successor(runId) -> string|null`
  - `rootOf(runId) -> string|null`
  - İkisi önce bellekteki haritaya, yoksa `routing_outcomes` tablosuna (`root_run_id`, `link_index`) bakar; sunucu yeniden başlasa da handle silinse de doğru döner.
  - `permissionMode === "plan"` ise bekçi `readOnly: true` ile kurulur.
  - `deps = { spawners: {claude, codex, cursor}, stampRun, broadcast, fireLoopAlert, gitStatus, now }`. Varsayılanlar gerçek modüllerdir.
- Davranış spec Bölüm 5'teki gibidir:
  - Devir sırası: sonraki uygun halka (`prepareLink`), `gitStatus` ve not `killRun` öncesinde eşzamansız hazırlanır. Hazırlık bitince tek eşzamanlı adımda halef kaydedilir, `killRun` çağrılır ve halefin `spawnRun` çağrısı yapılır. Hazırlık sırasında koşu kendiliğinden bittiyse devir yapılmaz.
  - Devretme notu: önceki halka, ölçüt, `detail`, `git status --porcelain` (en fazla 40 satır), "Önce çalışma ağacını incele, aynı adımı tekrarlama." Not tırnak içinde, veri olarak geçer.
  - `ollama:` halkasında `pitfalls` bloğu istemin başına eklenir.
  - `run_handoff` yayınlanır: `{ rootRunId, fromRunId, toRunId, link, reason }`.
  - Halef sahibi `stampRun("dashboard_runs", id, { ownerUserId, cwd })` ile damgalanır.
- Codex ve Cursor zarfları için bağdaştırıcılar bu dosyada yazılır. Biçim, ilgili başlatıcının gerçek zarf alanlarına bakılarak çıkarılır. Çevrilemeyen zarf `[]` döner.

- [ ] **Step 1: Write the failing tests** (sahte başlatıcılar `spawnRun` ile handle döner ve test geri çağırmaları elle tetikler).

```js
test("auto chain: ollama down -> starts claude:sonnet, outcome rows unavailable,unavailable,running", ...);
test("loop on link 0 -> successor registered before killRun, link 1 spawned with handoff note and pitfalls, run_handoff broadcast", ...);
test("successor inherits permissionMode/effort and owner", ...);
test("user kill (status killed without loop) -> outcome killed, no successor", ...);
test("completed -> outcome completed with duration, tokens, tool_calls, file_changed", ...);
test("successor spawn throws ECONCURRENCY -> outcome error, fireLoopAlert called once, no retry", ...);
test("mode conversation -> loop kills, alerts, no successor", ...);
test("permissionMode plan -> detector readOnly (idle never fires)", ...);
test("run completes during async handoff preparation -> no handoff", ...);
test("successor/rootOf fall back to routing_outcomes when not in memory", ...);
test("max_handoffs reached or chain exhausted -> stop + alert", ...);
test("malformed envelopes through onEnvelope never throw", ...);
test("each link gets a fresh detector (counters reset)", ...);
```

- [ ] **Step 2: Run** `node --test server/__tests__/routing-supervisor.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the supervisor and the three `onEnvelope`/`onStatus` taps.
- [ ] **Step 4: Run** the same command and `npm run test:server`. Expected: PASS. Mevcut başlatıcı testleri değişmeden geçmeli.
- [ ] **Step 5: Commit** `feat(routing): zincir yurutucusu ve otomatik devretme`

### Task 4: Run API bağlantısı

**Files:**
- Modify: `server/routes/run.js`
  - `POST /` gövdesinde `model === "auto"` ise `routing.resolveChain` ve `supervisor.startChain` kullanılır.
  - `runKind = mode`, `manual:false`.
  - `"auto"` dışındaki yol aynen kalır.
  - Elle seçilmiş koşular bugünkü yoldan gider ve asla durdurulmaz. Yalnız tespit, uyarı ve kayıt için `supervisor.watchOnly(handle, ctx)` bekçi bağlar; `recordOutcome(manual:1)` yazar, döngüde `loop_reason` doldurur ve `fireLoopAlert` çağırır. `watchOnly` için `spawnRun` çağrısına `onEnvelope`/`onStatus` verilir.
  - `GET /models` listesinin başına `{ id:"auto" }` öğesi eklenir; görünen etiket istemcide i18n anahtarıyla çevrilir. Öğe yalnız `provider` claude ise eklenir; codex ve cursor listeleri değişmez.
  - Koşu okuma yanıtlarına `rootRunId` ve `handedOffTo` eklenir. Değerler `supervisor.rootOf` ve `supervisor.successor` ile alınır; yoksa `null`.
- Modify: `server/lib/routing-supervisor.js` (`watchOnly`)
- Test: `server/__tests__/run-routing.test.js`. Rotayı supertest ile, sahte başlatıcıyla sınar. Mevcut run testlerindeki kurulum izlenir.

**Interfaces:**
- Consumes: Görev 2 ve Görev 3.
- Produces:
  - `POST /api/run` `model:"auto"` kabul eder.
  - Yanıt şekli aynıdır, ek olarak `rootRunId` ve `handedOffTo` alanları gelir.
  - `supervisor.watchOnly(handle, { link, cwd, runKind, ownerUserId })`

- [ ] **Step 1: Failing tests:**
  - `auto -> 201 with rootRunId===id`
  - `auto on local-only project with no local model -> 403 ELABEL`
  - `explicit model path unchanged (spawnRun args identical to before apart from onEnvelope/onStatus)`
  - `explicit model run in a loop is not killed; alert fired and outcome manual=1 loop_reason set`
  - `GET /api/run/models?provider=claude first item id auto`
- [ ] **Step 2: Run** `node --test server/__tests__/run-routing.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command and `npm run test:server`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(routing): run api otomatik model`

### Task 5: Akışlarda otomatik model ve zinciri izleme

**Files:**
- Modify: `server/lib/flows/agents.js`
  - `runClaude` `model === "auto"` ise `supervisor.startChain({ runKind:"flow_step", mode:"headless", ... })` kullanır.
  - İzleme döngüsü, handle bitmiş durumdaysa `supervisor.successor(id)` sorar; halef varsa onu izler.
  - Zaman aşımı tüm zincir için tektir; iptal o anki son halkayı öldürür.
- Modify: `server/lib/flows/parse.js`. Gerekirse `model: auto` geçerli değer olur.
- Test: `server/__tests__/flows-routing.test.js`

**Interfaces:**
- Consumes: Görev 3 (`startChain`, `successor`).
- Produces: akış adımında `model: auto`.

- [ ] **Step 1: Failing tests:**
  - `flow step auto: link0 killed with successor, link1 completes -> step exitCode 0`
  - `timeout spans chain and kills current link`
  - `poll sees killed while successor is being registered -> step not failed` (devir sırası yarışı)
  - `explicit model step unchanged`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:server`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(routing): akis adimlarinda otomatik model`

### Task 6: Terminal döngü uyarısı

**Files:**
- Modify: `server/lib/alerts.js`
  - `RULE_TYPES` içine `"loop"` eklenir.
  - `validateRuleConfig` şunu kabul eder: `criteria` alanı, `["repeat","error","idle"]` kümesinin boş olmayan bir alt kümesidir; varsayılan hepsidir.
  - `evaluateEvent` içinde, oturum başına bir `createDetector` tutulur (`Map`, en fazla 500 oturum, en eski düşer). Bekçi yalnız etkin bir `loop` kuralı varken tutulur.
  - Varsayılan `loop` kuralı tohumlanmaz; mevcut kurulumlarda yeni uyarı çıkmaz. Kuralın elle eklenmesi Görev 9 belgelerinde anlatılır.
  - Olay `PreToolUse` ise `{tool: event.tool_name, inputKey}` üretilir. Olay `PostToolUse` ve hatalıysa `{error}` üretilir. Token bilgisi olay verisinde varsa `tokens` eklenir; yoksa `idle` çalışmaz.
  - Kural `criteria` içinde olan bir nedenle tetiklenirse `fireAlert` çağrılır. `details` içinde `{ reason, detail, cwd, run_link }` bulunur.
  - `run_link`, yalnız `routing.localStatus().available` doğruysa `/run?cwd=<encoded>&model=auto` olur; değilse `null`.
- Test: `server/__tests__/alerts-loop.test.js`

**Interfaces:**
- Consumes: Görev 1 (`createDetector`, `inputKey`) ve Görev 2 (`localStatus`).
- Produces: `loop` kural türü; uyarı `details.run_link`.

- [ ] **Step 1: Failing tests:**
  - `loop rule validates criteria subset, rejects empty/unknown`
  - `3 identical PreToolUse Bash events fire one alert with reason repeat`
  - `criteria ['error'] ignores repeats`
  - `run_link null when no local model`
  - `malformed event never throws`
- [ ] **Step 2: Run** `node --test server/__tests__/alerts-loop.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:server`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(routing): terminal dongu uyarisi`

### Task 7: Yönlendirme API'si, izinler, OpenAPI ve CLI

**Files:**
- Modify: `server/routes/models.js`
  - `GET /routing` döner `{ config: getConfig(), local: localStatus() }`.
  - `PUT /routing` çağrısı `setConfig` yapar.
  - Mevcut `wrap` kullanılır. Bu uçlar `ayar:yaz` iznini mevcut `models` satırından alır.
- Create: `server/routes/routing.js`
  - `GET /outcomes` döner `{ items: summary({ scopeSql }) }`.
  - Süzgeç `scopeSql(req.user, "project_key")` ile yapılır.
  - `server/index.js` içinde `/api/routing` olarak bağlanır.
- Modify: `server/lib/permissions.js`. `routing/outcomes` için `veri:oku` satırı eklenir. Mevcut `row(...)` biçimi izlenir.
- Modify:
  - `openapi.yaml`, `server/openapi.js` ya da `server/openapi-extra`. Hangi dosyanın kaynak olduğu `scripts/generate-openapi-yaml.js` dosyasından doğrulanır.
  - `cli/commands/admin.js` ya da yeni `cli/commands/routing.js`. Komutlar: `ccam routing` (yapılandırmayı gösterir) ve `ccam routing outcomes`. Global seçenek adları tekrar kullanılmaz.
  - `docs/CLI.md`
- Test:
  - `server/__tests__/routing-api.test.js`
  - `server/__tests__/ccam-cli-framework.test.js` mevcut testi geçmeli.

**Interfaces:**
- Consumes: Görev 2.
- Produces:
  - `GET/PUT /api/models/routing`
  - `GET /api/routing/outcomes`
  - İstemci için: `modelsApi.getRouting()`, `modelsApi.putRouting(cfg)`, `routingApi.outcomes()`. Bunlar Görev 8'de `client/src/lib/cockpit.ts` içinde yazılır.

- [ ] **Step 1: Failing tests:**
  - `viewer GET /api/routing/outcomes 200 scoped to visible projects`
  - `member PUT /api/models/routing 403`
  - `admin PUT invalid chain 400; valid 200 and persisted`
  - `GET /api/models/routing without config returns defaults and local.available`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:server`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(routing): api, izin, openapi ve ccam`

### Task 8: Arayüz

**Files:**
- Modify: `client/src/pages/Models.tsx`. Yeni "Yönlendirme" bölümü, spec Bölüm 9 taslağındaki gibi:
  - yerel model seçici; seçenekler `GET /api/run/models?provider=claude` öğelerindeki `ollama:` modelleridir,
  - varsayılan zincir,
  - kural tablosu: ekleme ve silme,
  - döngü eşikleri,
  - `max_handoffs`,
  - kurulum uyarısı satırı,
  - "Yerel model sonuçları" tablosu; sütun adı "Tamamlama", "Başarı" değil.
- Modify: `client/src/pages/Run.tsx`
  - "Otomatik (yönlendirme)" seçeneği gösterilir; `GET /models` listesinden gelir.
  - Yanında, yerel model yoksa tek satırlık uyarı çıkar.
  - `run_handoff` mesajında koşu görünümü `toRunId` koşusuna geçer ve bir satır gösterir: `"<from link> döngüye girdi (<reason>), <to link> ile devam ediyor"`.
  - `?cwd=` ve `?model=auto` sorgu parametreleri formu ön doldurur.
- Modify: uyarı kural düzenleyici bileşeni (`client/src/components/AlertsNotifications*` ya da alert kural formu). `loop` türü ve `criteria` onay kutuları eklenir. Uyarı ayrıntısında `run_link` varsa "Kokpitte yerel modelle başlat" bağlantısı gösterilir.
- Modify:
  - `client/src/lib/cockpit.ts`: API çağrıları.
  - `client/src/lib/types.ts`: `RunHandoff` tipi.
  - WebSocket abonesi: `run_handoff` mesajı mevcut olay yoluna eklenir.
- Modify: `client/src/i18n/locales/{en,es,ko,tr,vi,zh}/*.json`. Yeni anahtarlar altısında da bulunur.
- Test:
  - Models ve Run sayfa testleri.
  - `client/src/pages/__tests__/screens.snapshot.test.tsx` anlık görüntüleri bilinçli olarak gözden geçirilip yenilenir (`cd client && npx vitest run -u`). Fark yalnız yeni bölüm ve seçenek olmalı.

**Interfaces:**
- Consumes: Görev 4 (`auto` model öğesi, `rootRunId`, `handedOffTo`), Görev 6 (`details.run_link`), Görev 7 (API).

- [ ] **Step 1: Failing tests:**
  - `Models routing section renders default chain and local warning when local.available false`
  - `adding a rule PUTs config`
  - `Run shows Otomatik option and switches view on run_handoff`
  - `alert rule form offers loop type`
- [ ] **Step 2: Run** `npm run test:client`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:client`, `cd client && npx tsc -b`, and `bash .claude/skills/i18n-parity/scripts/i18n-audit.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(routing): yonlendirme arayuzu`

### Task 9: Belgeler ve son kapı

**Files:**
- Modify:
  - `README-EN.md` ve aynaları: `README-CN.md`, `README-VN.md`, `README-KO.md`, `README-ES.md`.
  - `ARCHITECTURE.md`
  - `wiki/index.html`, eğer modeller bölümü varsa.
- Eklenecek içerik:
  - Model yönlendirme, döngü tespiti ve `loop` uyarı türü; `loop` kuralının elle nasıl ekleneceği (varsayılan kural yok).
  - `models.json` içindeki `routing` anahtarı.
  - Yeni API uçları ve `ccam routing` komutları.

`update-project-docs` ve `i18n-parity` skill'leri uygulanır.

- [ ] **Step 1: Run** `npm run format:check` (yoksa `npx prettier --check` ile değişen dosyalar), `cd client && npx tsc -b`, `npm run test:server`, `npm run test:client`. Expected: PASS. `check-headers.sh` fork dosyalarında bilinen nedenle başarısızdır; yalnız yeni dosyaların başlık taşıdığı kontrol edilir.
- [ ] **Step 2: Run** `bash .claude/skills/i18n-parity/scripts/i18n-audit.sh`. Expected: PASS.
- [ ] **Step 3: Commit** `docs(routing): yonlendirme ve dongu tespiti belgeleri`
