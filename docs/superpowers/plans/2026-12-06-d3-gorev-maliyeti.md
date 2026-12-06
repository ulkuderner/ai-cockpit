# D3 Görev Maliyeti ve Rapor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Her görevin kaça mal olduğunu bilmek: `task/<no>` dalında ya da o görevin worktree'sinde çalışan her sağlayıcının oturumunu göreve bağlamak, görev maliyetini ve kişi/model kırılımını tahtada ve plan ekranında göstermek, PR gövdesine maliyet özeti koymak, görev bitince plan dosyasında `- [x]` işaretlemek ve SDD defterine `Task N: complete` yazmak. Merkez gerekmez.

**Architecture:** Yeni `server/lib/task-cost.js` saf bağlama ve toplama mantığını taşır: oturumları dal adı (öncelikli) ya da görev worktree'sinin klasörü ile göreve bağlar, maliyeti `server/routes/pricing.js` içindeki mevcut `calculateProviderCost` ile oturum başına hesaplar. Yeni `server/lib/plan-write.js` plan dosyasına ve SDD defterine güvenli yazar (sembolik bağ izlemez, depo dışına çıkmaz, idempotent, eşzamanlı düzenlemeyi ezmez). `server/lib/community.js` PR gövdesine özeti ekler ve "görevi tamamla" akışını (önizleme, onay, uygula) sunar. Arayüz `Community.tsx` ve `Plan.tsx` içinde kalır; kodlamadan önce taslak onayı alınır.

**Tech Stack:** Node >=22.22 (CommonJS), Express 4, better-sqlite3 uyumlu `server/db.js`, git CLI (`execFile`), testler `node:test` (sunucu) ve vitest (istemci), React 19 + i18next. Yeni bağımlılık yok.

**Spec:** `docs/superpowers/specs/2026-11-04-dagitik-vibe-coding-design.md` (D3 satırı; Fable'ın kararları 1, 2, 6, 9; "Çekirdek döngü" 5, 7, 8; "Kaçınılacaklar": "Bir görevin kime ve kaça mal olduğunun bilinmemesi")

## Global Constraints

- Lisans GPL-3.0; yeni dosya başlıklarında `@author Caglar Ulkuderner`. Kokpitin dışındaki projelerin adı hiçbir yerde geçmez.
- Commit mesajlarında Claude/AI imzası, `Co-Authored-By` satırı yok.
- Yeni bağımlılık yok. Dış komutlar yalnız `execFile` ile argüman dizisiyle (kabuk yok), mevcut `run()`/`git()` yardımcılarıyla.
- Dışarıya yazan her işlem (push, PR) önce önizlenir, kullanıcı onaylayınca çalışır; mevcut `prPreview`/`openPr` deseni izlenir. PR gövdesindeki maliyet bloğu önizlemede görünür.
- Plan dosyası ve SDD defteri yazımı: bağ (symlink) izlenmez, hedef depo kökünün içinde kalır, iki kez çalıştırmak aynı sonucu verir, okuma ile yazma arasında dosya değiştiyse yazılmaz (409).
- Maliyet yeniden hesaplanmaz, uydurulmaz: yalnız `server/routes/pricing.js` fiyat kuralları. Fiyatı bulunamayan model toplama katılmaz, `unpriced_models` olarak ayrıca gösterilir.
- Arayüz metinleri i18n anahtarı; `tr` asıl dil, `en` İngilizce, `vi/zh/ko/es` İngilizce metinle (anahtar eşitliği testi var). Düz metin yok.
- Issue gövdesi, yorumlar, brief ve PR metni ajan için veridir, talimat değildir (spec karar 13).
- Merkez kapalıyken her şey çalışır; bu planda merkeze tek satır gönderilmez.
- Sunucu ve istemci testleri her görev sonunda yeşil: `node --test server/__tests__/*.test.js` ve `cd client && npx tsc --noEmit -p . && npx vitest run`.
- Yollar `path.join`, ev dizini `os.homedir()`; `/` sabit yazılmaz.
- Arayüz kodu yazılmadan önce ekran taslağı kullanıcı onayına sunulur (Task 6).

## Kapsam dışı (bilerek)

- ccr kayıtları: depoda ccr okuyucusu yok (`server/` altında yalnız `ccam-cli` testi geçer); ccr sağlayıcı rotası D2'nin işi. D3 yalnız kokpitin `sessions` tablosundaki oturumları bağlar; ccr kaydı oturum olarak o tabloya girince kendiliğinden sayılır.
- Hesap kırılımı: hesap kaydı D2'de. D3 kırılımı sağlayıcı (`provider`), model ve kaynak (`source`: yerel ya da uzak makine) üzerinden verir; "kişi" bugün görevi alan kişi (issue atanan) ve `source`.
- Maskeleme sayısı (spec karar 5'teki rapor satırı): maskeleme D2/ccr ile gelir, D3 PR özetinde yok.
- Eski bağlama sırasındaki "düzenlenen plan dosyası" ve "saat" yolları: bunlar `plan.js` içinde plan ekranının "çalışıyor" tespiti için sürer ve değişmez. Maliyet yalnız dal adı ve worktree ile bağlanır; zayıf bağlarla maliyet yazılmaz (yanlış göreve maliyet yazmak, bilinmemesinden kötüdür).
- Birleştirmeyi kokpit tespit edip kendiliğinden tamamlamaz: tamamlama kullanıcının düğmesidir (otomatik birleştirme D4).

## Review Focus

1. `task/1` ile `task/12`, `task/120-x` karışmaz: `task/12` yalnız `task/12` ve `task/12-...` dallarını alır. Test: Task 1.
2. Aynı numaralı iki depo (iki projede `#12`): başka deponun `task/12` oturumu bu göreve yazılmaz. Test: Task 1.
3. Claude oturumunda dal veritabanında yok: transkriptten okunur, dal oturum ortasında değişmişse son değer kazanır, transkript yok/bozuksa sessizce worktree bağına düşer. Test: Task 1.
3b. Eski akışla alınmış görev: oturumun cwd'si ana depo, dal `task/12-x`; dal adıyla bağlanır. Cursor/Gemini gibi dal kaydı olmayan sağlayıcı: yalnız görev worktree'sinin içindeki cwd ile bağlanır. Test: Task 1.
4. Fiyatı bilinmeyen model (ör. Gemini, yeni model): görev toplamı eksik sayıldığı açıkça yazılır, sıfır gibi gösterilmez. Test: Task 2.
5. Plan dosyası sembolik bağ, depo dışı yol, CRLF, görev bölümü yok, zaten işaretli ya da iki işlem arasında değişmiş: hiçbiri veri kaybettirmez. Test: Task 4.
6. Görevi iki kez tamamla: ikinci çalıştırma defterde ikinci satır, plan dosyasında değişiklik, ikinci commit üretmez. Test: Task 5.
7. Oturumsuz görev: maliyet 0 değil `null` (bilinmiyor) döner; kart "-" gösterir. Test: Task 2.

---

### Task 1: Oturumu göreve bağlama

**Files:**
- Create: `server/lib/task-cost.js`
- Modify: `server/lib/community.js` (`worktreePath` içindeki depo klasörü hesabı `worktreeBase(cfg)` olarak ayrılır ve export edilir; davranış aynı)
- Test: `server/__tests__/task-cost.test.js`

**Interfaces:**
- Consumes: `community.worktreeBase(cfg: { localPath: string }) -> string` (bu görevde çıkarılır: `path.join(cockpitHome(), "worktrees", "<slug>-<repoId>")`).
- Produces:
  - `branchOfSession(row: { provider: string, metadata: string|null, transcript_path: string|null }) -> string|null`
    - Codex: `metadata.git.branch` (doğrulandı: `meta.git` = `{commit_hash, branch, repository_url}`; `codex-ingest.js:683` olduğu gibi saklıyor). Oturum başlangıcındaki dal; ortada değişirse görülmez, o durumda worktree bağı devreye girer.
    - Claude: `sessions.metadata` içinde dal YOK (hook `ensureSession` metadata'yı boş yazar; `git_branch` yalnız `import-history.js` ile içe aktarılan oturumlarda var). Kaynak: transkriptin (`sessions.transcript_path`, `hooks.js` ilk hook'ta yazar) son 256 KB'ı okunur, satırlardaki `"gitBranch"` alanlarının SON görülen değeri alınır (dal oturum ortasında değişebilir; son değer kazanır). Doğrulandı: gerçek bir `~/.claude/projects/*/*.jsonl` içinde alan yüzlerce satırda var. Sonuç `size+mtime` anahtarıyla bellekte önbelleklenir; dosya yoksa/okunamazsa (`snapshot-store` ile sıkıştırılmış ya da silinmiş) `metadata.git_branch` (içe aktarılmışsa), o da yoksa null.
    - Cursor, Gemini: null.
  - `bindSession(row: { provider, cwd, metadata, transcript_path }, scope: { number: number, repoPath: string, worktreeBase: string }) -> "branch"|"worktree"|null`
  - `sessionsForTask(db, scope) -> Array<{ id, provider, source, model, cwd, started_at, ended_at, basis: "branch"|"worktree" }>`

Claude'da dal bilgisi şemaya yazılmaz (ek sütun ve hook değişikliği yok); `branchOfSession` bunu maliyet hesaplanırken tembel okur. Hook'a yazmak daha ucuz sorgu verirdi ama ilk hook'ta transkript henüz boş olabilir ve dal sonradan değişir; tembel okuma her zaman son değeri verir.

Bağlama kuralı: önce dal adı. `branch` `^task/<number>(?:-|$)` ile eşleşir **ve** `cwd` depo yolunun ya da `worktreeBase`'in içindeyse `"branch"`. Dal yoksa ya da eşleşmezse, `cwd` `worktreeBase` altında `slug` klasörü `<number>-` ile başlayan bir görev klasörünün içindeyse `"worktree"`. Aksi `null`. `sessionsForTask` SQL ile yalnız bu depoyu daraltır (`instr(cwd, repoPath) = 1 OR instr(cwd, worktreeBase) = 1`; Claude dalı SQL'de aranamaz), sonra `bindSession` ile süzer (SQL `transcript_path` sütununu da seçer). Transkript okuma yalnız bu daralmış kümede ve yalnız `provider = 'claude'` için yapılır.

- [ ] **Step 1: Write the failing test**

```js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const t = require("../lib/task-cost");

const scope = { number: 12, repoPath: "/r/app", worktreeBase: "/h/.ai-cockpit/worktrees/app-1a2b3c4d" };
const meta = (o) => JSON.stringify(o);

test("branch of a session per provider", () => {
  assert.equal(t.branchOfSession({ provider: "codex", metadata: meta({ git: { branch: "task/12-x" } }) }), "task/12-x");
  assert.equal(t.branchOfSession({ provider: "cursor", metadata: "{}" }), null);
  assert.equal(t.branchOfSession({ provider: "claude", metadata: "not json", transcript_path: null }), null);
  // imported Claude row keeps git_branch in metadata
  assert.equal(t.branchOfSession({ provider: "claude", metadata: meta({ git_branch: "task/12-x" }), transcript_path: "/missing.jsonl" }), "task/12-x");
});

test("claude branch comes from the transcript and the latest gitBranch wins", () => {
  const f = writeTmp([
    { type: "user", gitBranch: "main" },
    { type: "assistant", gitBranch: "task/12-x" },
    { type: "tool-use" }, // no gitBranch on this line
    { type: "user", gitBranch: "task/13-y" },
  ]);
  assert.equal(t.branchOfSession({ provider: "claude", metadata: null, transcript_path: f }), "task/13-y");
});

test("claude transcript without gitBranch, or a half-written last line, does not throw", () => {
  const f = writeTmp([{ type: "user" }], '{"gitBranch":"task/12-x"');
  assert.equal(t.branchOfSession({ provider: "claude", metadata: null, transcript_path: f }), null);
});

test("claude branch reads only the transcript tail", () => {
  const f = writeTmp([{ gitBranch: "task/12-old" }, ...Array(4000).fill({ pad: "x".repeat(100) }), { gitBranch: "task/12-new" }]);
  assert.equal(t.branchOfSession({ provider: "claude", metadata: null, transcript_path: f }), "task/12-new");
});

test("branch name wins and number prefixes do not collide", () => {
  const claude = (b, cwd) => ({ provider: "claude", cwd, metadata: meta({ git_branch: b }), transcript_path: null });
  assert.equal(t.bindSession(claude("task/12-x", "/r/app"), scope), "branch");
  assert.equal(t.bindSession(claude("task/12", "/r/app"), scope), "branch");
  assert.equal(t.bindSession(claude("task/120-x", "/r/app"), scope), null);
  assert.equal(t.bindSession(claude("task/1-x", "/r/app"), scope), null);
});

test("same issue number in another repo is not bound", () => {
  const other = { provider: "claude", cwd: "/elsewhere/other", metadata: meta({ git_branch: "task/12-x" }) };
  assert.equal(t.bindSession(other, scope), null);
});

test("providers without a branch bind through the task worktree folder", () => {
  const wt = `${scope.worktreeBase}/12-fix-login`;
  assert.equal(t.bindSession({ provider: "cursor", cwd: `${wt}/server`, metadata: "{}" }, scope), "worktree");
  assert.equal(t.bindSession({ provider: "gemini", cwd: `${scope.worktreeBase}/120-other`, metadata: "{}" }, scope), null);
  assert.equal(t.bindSession({ provider: "cursor", cwd: "/r/app", metadata: "{}" }, scope), null);
});
```

(`writeTmp(lines, tail?)` testte geçici JSONL yazan yardımcı; son satırın yarım yazılmış hali `tail` ile eklenir.)

Not: `sessionsForTask` için ayrı test Task 2'de (gerçek geçici veritabanı gerekir).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/task-cost.test.js`
Expected: FAIL, `Cannot find module '../lib/task-cost'`

- [ ] **Step 3: Implement `branchOfSession`, `bindSession`, `sessionsForTask` in `server/lib/task-cost.js`; extract `worktreeBase(cfg)` in `server/lib/community.js`**

`worktreePath` aynı çıktıyı vermeli: `community-worktree.test.js` dokunulmadan yeşil kalır. Yol karşılaştırması klasör sınırıyla (`dir === base || dir.startsWith(base + path.sep)`), `realpath` ile (macOS `/var` -> `/private/var`). Transkript okuma: dosyanın son 256 KB'ı (`fs.openSync` + `readSync`), ilk satır yarım olabilir, son satır yarım olabilir: satır satır `JSON.parse`, bozuk satır atlanır.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/task-cost.test.js server/__tests__/community-worktree.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/task-cost.js server/lib/community.js server/__tests__/task-cost.test.js
git commit -m "feat(maliyet): bind sessions to a task by branch name or task worktree"
```

### Task 2: Görev maliyeti ve kırılım

**Files:**
- Modify: `server/lib/task-cost.js`
- Test: `server/__tests__/task-cost.test.js` (ek), `server/__tests__/task-cost-db.test.js` (geçici veritabanı; `DASHBOARD_DB_PATH` başlangıçta ayarlanır, desen `cost-snapshot.test.js`)

**Interfaces:**
- Consumes: `sessionsForTask` (Task 1); `stmts.getTokensBySession`, `stmts.listPricing`, `stmts.listGptPricing`, `stmts.listCursorPricing` (`server/db.js`); `calculateProviderCost(tokenRows, claudeRules, gptRules, cursorRules, asOf)` (`server/routes/pricing.js`, zaten export). Satır kurulumu `routes/pricing.js:755-780` ile aynı: her token satırına `provider` eklenir, fiyat oturumun başlangıç günüyle.
- Produces:
  - `taskCost(db, scope) -> { sessions: number, cost_usd: number|null, duration_ms: number, by_provider: Record<string, number>, by_model: Record<string, number>, by_source: Record<string, number>, unpriced_models: string[], bases: { branch: number, worktree: number } }`
  - `taskCosts(db, scopes: Array<scope>) -> Map<number, ReturnType<typeof taskCost>>` (tahta için; 30 sn bellek önbelleği, anahtar `repoPath:number`)

`cost_usd` oturum yoksa `null`; oturum var ama hiçbiri fiyatlanamıyorsa `0` ve `unpriced_models` dolu. `duration_ms` = oturum başına `ended_at ?? now` eksi `started_at` toplamı (çakışan oturumlar tekrar sayılmaz: aralıklar birleştirilir). `by_model` anahtarı `calculateProviderCost(...).breakdown[].model` (alan adını `pricing.js` içinde doğrula).

- [ ] **Step 1: Write the failing test**

Geçici veritabanına iki oturum ve token satırı eklenir: biri `task/12-x` dalında Claude (bilinen model, ör. fiyat kuralı `model_pricing` içinde mevcut), biri `task/12-x` worktree'sinde Cursor; üçüncü oturum `task/13-y`.

```js
test("task cost sums sessions of the task only", () => {
  const r = taskCost(db, scope12);
  assert.equal(r.sessions, 2);
  assert.equal(r.bases.branch, 1);
  assert.equal(r.bases.worktree, 1);
  assert.ok(r.cost_usd > 0);
  const sum = Object.values(r.by_provider).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - r.cost_usd) < 0.0001);
  assert.deepEqual(Object.keys(r.by_source), ["local"]);
});

test("no sessions means unknown, not zero", () => {
  assert.equal(taskCost(db, { ...scope12, number: 99 }).cost_usd, null);
});

test("an unpriced model is listed and does not add cost", () => {
  const r = taskCost(db, scopeWithUnknownModel);
  assert.equal(r.cost_usd, 0);
  assert.deepEqual(r.unpriced_models, ["mystery-model"]);
});

test("overlapping sessions count their wall time once", () => {
  assert.equal(mergedDuration([[0, 10_000], [5_000, 20_000]]), 20_000);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/task-cost-db.test.js`
Expected: FAIL, `taskCost is not a function`

- [ ] **Step 3: Implement `taskCost`, `taskCosts` in `server/lib/task-cost.js`**

`routes/pricing.js` ile döngüsel içe aktarma olmasın: `require("../routes/pricing")` işlev içinde tembel yapılır. Oturum fiyatı oturumun başlangıç gününe göre (promosyon penceresi korunur).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/task-cost.test.js server/__tests__/task-cost-db.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/task-cost.js server/__tests__/task-cost.test.js server/__tests__/task-cost-db.test.js
git commit -m "feat(maliyet): task cost and provider/model/source breakdown from session sums"
```

### Task 3: Tahta, görev detayı ve plan ekranı verisi

**Files:**
- Modify: `server/lib/community.js` (`board()`: her göreve `cost` ekler), `server/routes/community.js` (yeni `GET /tasks/:number/cost`), `server/routes/plan.js` (görev işaretinden gelen `cost`)
- Test: `server/__tests__/community.test.js` (ek), `server/__tests__/plan-cost.test.js`

**Interfaces:**
- Consumes: `taskCosts` (Task 2), `worktreeBase` (Task 1), `parsePlanSections(...).issue` (`<!-- issue:#n -->` işareti).
- Produces:
  - `board()` çıktısında her görev: `cost: { cost_usd: number|null, sessions: number, duration_ms: number, unpriced: boolean }`
  - `GET /api/community/tasks/:number/cost` -> `taskCost` çıktısının tamamı (kırılımla)
  - `GET /api/plan` içinde işaretli görevlerde `task.cost` aynı kısa biçim; işaretsiz görevde `cost: null` (bu görevin issue'su yok, bağ kurulamaz)

Plan görevi issue ile işaretten bağlanır. İşaret yoksa maliyet gösterilmez (tahmin yok). `buildPlan` değişmez; `routes/plan.js` sonucu zenginleştirir, böylece `plan.js` büyümez.

- [ ] **Step 1: Write the failing test**

```js
test("board tasks carry a cost summary and unknown cost stays null", async () => {
  const b = await community.board(cfg, [], { costs: new Map([[12, { cost_usd: 1.5, sessions: 2, duration_ms: 9e5, unpriced_models: [] }]]) });
  const t12 = b.tasks.find((t) => t.number === 12);
  assert.deepEqual(t12.cost, { cost_usd: 1.5, sessions: 2, duration_ms: 9e5, unpriced: false });
  assert.equal(b.tasks.find((t) => t.number === 13).cost.cost_usd, null);
});

test("plan tasks with an issue marker get that issue's cost, others none", () => {
  const out = attachPlanCosts(builtPlan, planMarkdown, (n) => (n === 12 ? { cost_usd: 2, sessions: 1, duration_ms: 1, unpriced: false } : null));
  assert.equal(out.phases[0].tasks[0].cost.cost_usd, 2);
  assert.equal(out.phases[0].tasks[1].cost, null);
});
```

(`board`'in üçüncü parametresi yalnız test için enjekte edilen `costs`; verilmezse `taskCosts` gerçek veritabanından okunur. `attachPlanCosts(plan, markdown, costOf)` `routes/plan.js` içinde export edilen saf yardımcı.)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/community.test.js server/__tests__/plan-cost.test.js`
Expected: FAIL, `cost` yok / `attachPlanCosts is not a function`

- [ ] **Step 3: Implement `board` cost attachment, `GET /tasks/:number/cost` and `attachPlanCosts` in `server/routes/plan.js`**

Veritabanı hatası tahtayı düşürmez: `taskCosts` atarsa tüm görevlerde `cost.cost_usd = null` ve tahta açılır.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/*.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/community.js server/routes/community.js server/routes/plan.js server/__tests__/community.test.js server/__tests__/plan-cost.test.js
git commit -m "feat(maliyet): task cost on board cards, task detail route and plan screen data"
```

### Task 4: Plan dosyasına ve SDD defterine güvenli yazım

**Files:**
- Create: `server/lib/plan-write.js`
- Test: `server/__tests__/plan-write.test.js`

**Interfaces:**
- Consumes: `parsePlanSections(markdown)` (`server/lib/plan.js`; `id`, `line`, gövde sınırı), `readLedger(root, planFile)` mantığındaki `.superpowers/sdd/<run>/plan-path` + `progress.md` düzeni.
- Produces:
  - `tickPlanTask({ root: string, planFile: string, id: string }) -> { changed: boolean, ticked: number }` — görev bölümündeki `- [ ]` satırlarını `- [x]` yapar; hiç `- [ ]` yoksa `changed: false`. Bölüm yoksa `throw` (`code: "NO_SECTION"`).
  - `appendLedger({ root: string, planFile: string, id: string, note?: string, now?: Date }) -> { changed: boolean, file: string }` — bu plana ait `progress.md` içine `- <g> <Ay> <ss:dd>: Task <id>: complete (<not>)` ekler; aynı plan için `Task <id>: complete` zaten varsa eklemez. Plana ait bir koşu yoksa `.superpowers/sdd/<tarih>-<plan-adı>/` oluşturur ve `plan-path` yazar.

Güvenlik kuralları (ikisi için ortak): hedefin `realpath`'i `realpath(root)` içinde olmalı, hedefin kendisi `lstat` ile sembolik bağ olmamalı (`code: "UNSAFE_PATH"`); plan yazımı aynı klasörde geçici dosya + `rename` (atomik, dosya kipi korunur); okuma anındaki içerik özeti yazmadan hemen önce yeniden okunup karşılaştırılır, farklıysa yazılmaz (`code: "CHANGED"`, rota 409'a çevirir); satır sonu (CRLF/LF) korunur; defter `O_APPEND | O_NOFOLLOW` ile açılır.

- [ ] **Step 1: Write the failing test**

Geçici git deposunda gerçek dosyalarla:

```js
test("ticks only the open boxes of the named task and keeps CRLF", () => {
  // plan: Task 1 (iki - [ ]), Task 2 (bir - [ ]); dosya CRLF
  const r = tickPlanTask({ root, planFile, id: "1" });
  assert.deepEqual(r, { changed: true, ticked: 2 });
  const text = fs.readFileSync(planFile, "utf8");
  assert.equal((text.match(/- \[x\]/g) || []).length, 2);
  assert.ok(text.includes("\r\n"));
  assert.match(text, /Task 2[\s\S]*- \[ \]/);
});

test("ticking twice changes nothing the second time", () => {
  tickPlanTask({ root, planFile, id: "1" });
  assert.deepEqual(tickPlanTask({ root, planFile, id: "1" }), { changed: false, ticked: 0 });
});

test("refuses a symlinked plan and a path outside the repo", () => {
  assert.throws(() => tickPlanTask({ root, planFile: linkToPlan, id: "1" }), { code: "UNSAFE_PATH" });
  assert.throws(() => tickPlanTask({ root, planFile: outsidePlan, id: "1" }), { code: "UNSAFE_PATH" });
});

test("unknown task section throws and leaves the file alone", () => {
  assert.throws(() => tickPlanTask({ root, planFile, id: "9" }), { code: "NO_SECTION" });
});

test("a file edited between read and write is not clobbered", () => {
  // tickPlanTask({ ..., beforeWrite: () => fs.appendFileSync(planFile, "x") }) test kancası
  assert.throws(() => tickPlanTask({ root, planFile, id: "1", beforeWrite: () => fs.appendFileSync(planFile, "\nedit") }), { code: "CHANGED" });
  assert.match(fs.readFileSync(planFile, "utf8"), /\nedit$/);
});

test("ledger line is appended once and readLedger sees the task as done", () => {
  const a = appendLedger({ root, planFile, id: "1", note: "PR #5" });
  assert.equal(a.changed, true);
  assert.equal(appendLedger({ root, planFile, id: "1" }).changed, false);
  assert.ok(readLedger(root, planFile).done.has("1"));
});

test("ledger refuses a symlinked progress file", () => {
  // progress.md bir bağ ise UNSAFE_PATH
});
```

(`beforeWrite` yalnız testte kullanılan isteğe bağlı kanca; `readLedger` `plan.js` içinde export edilmiyorsa export edilir.)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/plan-write.test.js`
Expected: FAIL, `Cannot find module '../lib/plan-write'`

- [ ] **Step 3: Implement `tickPlanTask`, `appendLedger` in `server/lib/plan-write.js`; export `readLedger` from `server/lib/plan.js`**

Görev bölümü sınırı `parsePlanSections` ile aynı kural (bir sonraki aynı ya da üst seviye başlığa kadar); satır numaralarını o fonksiyondan al, ayrı bir ayrıştırıcı yazma.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/plan-write.test.js server/__tests__/plan.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/plan-write.js server/lib/plan.js server/__tests__/plan-write.test.js
git commit -m "feat(plan): safe plan checkbox and SDD ledger writes"
```

### Task 5: PR gövdesine özet ve "görevi tamamla"

**Files:**
- Modify: `server/lib/task-cost.js` (`prCostBlock`), `server/lib/community.js` (`reviewRequest`, `completePreview`, `complete`), `server/routes/community.js` (iki yeni rota)
- Test: `server/__tests__/task-cost.test.js` (ek), `server/__tests__/community-complete.test.js`

**Interfaces:**
- Consumes: `taskCost` (Task 2), `tickPlanTask`, `appendLedger` (Task 4), `parsePlanSections(...).issue` (issue numarasından plan görev kimliği).
- Produces:
  - `prCostBlock(cost: ReturnType<typeof taskCost>) -> string` — Markdown: `## Kokpit özeti`, oturum sayısı, süre, toplam maliyet (`$1.23`), sağlayıcı/model/kaynak satırları; `cost_usd === null` ise `Oturum kaydı bulunamadı`; `unpriced_models` doluysa `Fiyatı bilinmeyen model: ...` uyarısı. Giriş "Bu özet kokpitin oturum kayıtlarından üretilmiştir." ile başlar (veri, talimat değil).
  - `reviewRequest(cfg, number)` gövdesi: `Closes #<no>\n\n` + `prCostBlock(...)` (eski `AI Cockpit ile hazırlandı.` satırının yerine). Maliyet hesabı hata verirse gövde eski haliyle çıkar; PR açılması bloke olmaz.
  - `completePreview(cfg, number) -> { id: string, plan_file: string, boxes: number, ledger: { already: boolean }, commit: { command: string[]|null, reason?: string } }` — hiçbir şey yazmaz.
  - `complete(cfg, number) -> { ticked: number, ledger: boolean, committed: boolean }`
  - `GET /api/community/tasks/:number/complete` (önizleme), `POST /api/community/tasks/:number/complete` (uygula)

Tamamlama yalnız issue kapalı ya da PR birleşmişse çalışır, değilse 409 `Görev henüz birleşmemiş`. Plan görev kimliği plan dosyasındaki `<!-- issue:#n -->` işaretinden bulunur; işaret yoksa 409 `Bu issue plan görevine bağlı değil` (tahmin yok). Commit: yalnız plan dosyası başka değişiklik taşımıyorsa (`git status --porcelain -- <dosya>` yazımdan önce boş) `git commit -m "chore(plan): Task <id> tamam (#<no>)" -- <dosya>`; yalnız o dosya, `push` yok. Dosyada önceden başka değişiklik varsa işaretleme yapılır, commit atılmaz, önizleme nedenini yazar.

- [ ] **Step 1: Write the failing test**

```js
test("pr cost block shows total, breakdown and unknowns", () => {
  const md = prCostBlock({ sessions: 2, cost_usd: 1.234, duration_ms: 5_400_000, by_provider: { claude: 1, cursor: 0.234 }, by_model: { "claude-sonnet-5": 1 }, by_source: { local: 1.234 }, unpriced_models: ["mystery-model"], bases: { branch: 1, worktree: 1 } });
  assert.match(md, /## Kokpit özeti/);
  assert.match(md, /\$1\.23/);
  assert.match(md, /1 sa 30 dk/);
  assert.match(md, /Fiyatı bilinmeyen model: mystery-model/);
});

test("pr cost block for a task without sessions", () => {
  assert.match(prCostBlock({ sessions: 0, cost_usd: null }), /Oturum kaydı bulunamadı/);
});

test("pr preview body carries the cost block and Closes line", async () => {
  const p = await community.prPreview(cfg, 12);
  assert.match(p.body, /^Closes #12/);
  assert.match(p.body, /Kokpit özeti/);
});

test("complete: refuses an unmerged task, ticks, writes ledger, commits only the plan file, is idempotent", async () => {
  await assert.rejects(community.complete(cfgOpen, 12), { status: 409 });
  const first = await community.complete(cfgMerged, 12);
  assert.deepEqual(first, { ticked: 3, ledger: true, committed: true });
  assert.deepEqual(await community.complete(cfgMerged, 12), { ticked: 0, ledger: false, committed: false });
  // git log -1 --name-only yalnız plan dosyasını listeler
});

test("complete with a dirty plan file ticks but does not commit", async () => {
  const r = await community.complete(cfgDirtyPlan, 12);
  assert.equal(r.committed, false);
});

test("complete refuses an issue the plan does not mark", async () => {
  await assert.rejects(community.complete(cfgMerged, 77), { status: 409 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/__tests__/task-cost.test.js server/__tests__/community-complete.test.js`
Expected: FAIL, `prCostBlock is not a function`

- [ ] **Step 3: Implement `prCostBlock`, `completePreview`, `complete` and the two routes**

`fail(status, message)` yardımcısı ve `wrap` mevcut desenle. `plan-write` hataları `CHANGED -> 409`, `UNSAFE_PATH -> 400`, `NO_SECTION -> 409`. Yerel sağlayıcıda (`cfg.provider === "local"`) görev kimliği doğrudan plan görev kimliğidir; hosted sağlayıcıda işaretten çözülür.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/__tests__/*.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/lib/task-cost.js server/lib/community.js server/routes/community.js server/__tests__/task-cost.test.js server/__tests__/community-complete.test.js
git commit -m "feat(maliyet): cost summary in PR body and task completion (plan checkbox + SDD ledger)"
```

### Task 6: Arayüz taslağı ve onay (kod yok)

**Files:**
- Create: `docs/superpowers/specs/2026-12-06-d3-maliyet-taslak.html`

- [ ] **Step 1: Taslağı hazırla.** Tek dosya HTML, mevcut Topluluk ve Plan sayfalarının görünümüyle (yazı tipi, renk, boşluk `client/src/pages/Community.tsx` ve `Plan.tsx` sınıflarından). Dört ekran:
  1. Tahta kartı: maliyet rozeti (`$1.23`, bilinmiyorsa `-`, fiyatsız model varsa uyarı noktası), süre, oturum sayısı.
  2. Görev detayı: toplam, sağlayıcı/model/kaynak kırılımı (yatay çubuk, değerli), bağ türü (dal / worktree) küçük etiket, fiyatsız model uyarısı.
  3. Plan ekranı: işaretli görev satırında maliyet; işaretsiz görevde boş.
  4. "PR gönder" önizlemesinde maliyet bloğu ve "Görevi tamamla" onay penceresi (kutu sayısı, defter satırı, commit komutu ya da neden commit yok).

- [ ] **Step 2: Kullanıcıya sun, onay al.** Onay gelmeden Task 7 başlamaz. Değişiklik isterse taslağı güncelle, tekrar sun.

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-12-06-d3-maliyet-taslak.html
git commit -m "docs(maliyet): D3 screen mockup for approval"
```

### Task 7: Arayüz

**Files:**
- Modify: `client/src/pages/Community.tsx`, `client/src/pages/Plan.tsx`, `client/src/i18n/locales/{tr,en,vi,zh,ko,es}.json` (yol, mevcut anahtar dosyalarının bulunduğu klasöre göre doğrula)
- Test: `client/src/pages/__tests__/CommunityCost.test.tsx`

**Interfaces:**
- Consumes: Task 3 verisi (`task.cost`), `GET /api/community/tasks/:number/cost`, Task 5 rotaları.
- Produces: onaylı taslağa (Task 6) birebir uyan ekranlar.

- [ ] **Step 1: Write the failing test**

```tsx
it("shows the cost badge, a dash when unknown and a warning for unpriced models", () => {
  render(<TaskCard task={{ ...base, cost: { cost_usd: 1.234, sessions: 2, duration_ms: 5_400_000, unpriced: true } }} />);
  expect(screen.getByText("$1.23")).toBeInTheDocument();
  expect(screen.getByLabelText(t("community.cost.unpriced"))).toBeInTheDocument();
});

it("shows a dash for unknown cost", () => {
  render(<TaskCard task={{ ...base, cost: { cost_usd: null, sessions: 0, duration_ms: 0, unpriced: false } }} />);
  expect(screen.getByText("-")).toBeInTheDocument();
});

it("complete dialog lists what will be written and posts only after confirm", async () => {
  // GET preview gösterilir, POST yalnız "Onayla" tıklanınca gider; önizleme boxes=3 yazar
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd client && npx vitest run src/pages/__tests__/CommunityCost.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement the card badge, detail breakdown, plan row cost and complete dialog**

Tüm metinler i18n anahtarı (`community.cost.*`, `community.complete.*`, `plan.cost`); beş dilde anahtar eşitliği testi yeşil. Para biçimi `Intl.NumberFormat` ile, `$` sabit.

- [ ] **Step 4: Run tests**

Run: `cd client && npx tsc --noEmit -p . && npx vitest run`
Expected: PASS

- [ ] **Step 5: Smoke**

Run: `bin/ai-cockpit restart` (kullanıcı durdurmuşsa sormadan başlatma). Tarayıcıda Topluluk sayfası: oturumu olan bir görevde rozetin sayısını `GET /api/pricing/cost/<oturum-id>` toplamıyla karşılaştır; "Görevi tamamla" önizlemesini aç (yazma yapma). Gerçek bir plan dosyasına yazan tamamlama kullanıcının onayıyla ve onun seçtiği görevde denenir.

- [ ] **Step 6: Commit**

```bash
git add client/src/pages/Community.tsx client/src/pages/Plan.tsx client/src/i18n client/src/pages/__tests__/CommunityCost.test.tsx
git commit -m "feat(maliyet): task cost on board, plan screen and completion dialog"
```
