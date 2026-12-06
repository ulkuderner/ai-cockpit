# D5 Öneri Motoru v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spec'teki beş öneri kuralını saf fonksiyon olarak yazmak, girdilerini bugün var olan veriden (limit pencereleri, iş tahtası, SDD defteri) ve D2/D3/D4'ün sağlayacağı arayüzlerden beslemek, çıkan önerileri yoksayılabilir kart olarak göstermek. Hiçbir öneri kendiliğinden uygulanmaz. Merkez gerekmez.

**Architecture:** `server/lib/suggestions/` altında üç küçük modül: `rules.js` (beş saf kural, hepsi `Suggestion[]` döner, girdi eksikse boş dizi), `inputs.js` (mevcut modüllerden düz veri toplar; D2/D3/D4 henüz yoksa ilgili alan `null`), `store.js` (yoksayma ve bildirim kaydı, `~/.ai-cockpit/suggestions.json`). `server/routes/suggestions.js` her istekte kuralları çalıştırıp yoksayılanları süzer. Arayüz yeni bir "Öneriler" sayfası artı Community sayfasının üstünde kart şeridi; kodlamadan önce taslak onayı alınır.

**Tech Stack:** Node >=22.22 (CommonJS), Express 4, testler `node:test` (sunucu) ve vitest (istemci), React 19 + i18next. Yeni bağımlılık yok.

**Spec:** `docs/superpowers/specs/2026-11-04-dagitik-vibe-coding-design.md` ("Öneri motoru" beş kural; Fable'ın kararları 7 ve 12; D5 satırı; "Builder'a bırakılanlar": kural eşik sayıları)

## Global Constraints

- Lisans GPL-3.0; yeni dosya başlıklarında `@author Caglar Ulkuderner`. Kokpitin dışındaki projelerin adı hiçbir yerde geçmez.
- Commit mesajlarında Claude/AI imzası, `Co-Authored-By` satırı yok.
- Yeni bağımlılık yok.
- Kurallar saftır: dosya, ağ, saat okumaz; "şimdi" ve eşikler parametre. Karar 12: öneri uygulanmaz, yalnız kart üretilir; kod hiçbir yerde model, hesap veya görev durumunu kendisi değiştirmez.
- Abonelik hesabı yalnız sahibine önerilir (spec karar 4): kural 3 başka kişinin abonelik hesabını asla aday yapmaz.
- Girdi eksikse kural sessizce `[]` döner (hata yok). D5, D2/D3/D4'ten önce ya da sonra gelebilir.
- Arayüz metinleri i18n anahtarı; `tr` asıl dil, `en` İngilizce, `vi/zh/ko/es` İngilizce metinle (anahtar eşitliği testi var). Sunucu önerilerde düz cümle değil `titleKey` + `params` döner.
- Eşikler tek yerde: `DEFAULT_THRESHOLDS` (`rules.js`), kural testleri sınır değerlerini sabitler.
- Sunucu ve istemci testleri her görev sonunda yeşil: `node --test server/__tests__/*.test.js` ve `cd client && npx tsc --noEmit -p . && npx vitest run`.
- Arayüz kodu yazılmadan önce ekran taslağı kullanıcı onayına sunulur (Task 7).

## Bugün var olan girdiler ve kalanlar

| Girdi | Durum | Kaynak |
|---|---|---|
| Aktif hesabın 5 saatlik / haftalık doluluğu | VAR (Claude ve Codex, tek aktif hesap) | `getLimits()` in `server/lib/usage-limits.js` -> `{claude:{five_hour,seven_day}, codex:{...}}`, pencere `{used_percent, resets_at}` (saniye) |
| `est`, alan (`area`), `stale`, `state`, `branch`, `last_activity_at` | VAR | `buildBoard` görev nesnesi, `server/lib/community.js`; `stale` kalp atışı 4 saat (`staleHours`) kuralıyla zaten hesaplı |
| Düzeltme turu sayısı | KISMEN: SDD defteri `Task 3a: fix round 1/5` satırlarını yazıyor, `readLedger` (`server/lib/plan.js`) okumuyor | Task 1 ekler; plan görev kimliği `branchTask(branch)` ile bulunur |
| Görevin kullandığı model | YOK | D3 (görev maliyeti, dal adıyla oturum bağlama) |
| Hesap kaydı: diğer hesaplar, tür (abonelik/API/yerel), sahibi; yerel model listesi | YOK | D2 |
| Gözden geçirenin bulguları (`kind`) | YOK | D4 |
| Lidere bildirim | YOK (merkez) | M2; D5 yalnız yerel push + kartta `audience` alanı |

## Kapsam dışı (bilerek)

- Geçmiş başarıya dayalı eşikler ve RouteLLM benzeri öğrenme (karar 12: veri birikince sonra).
- Önerinin otomatik uygulanması, "Kabul et" ile model/hesap değiştirme: yok. "Gördüm" yalnız kartı kapatır.
- Lidere merkezden bildirim: M2. Bu planda lider bilgisi kartta ve yerel push metninde kalır.
- Hesap havuzu doluluğu girdisi (spec girdi listesinde): havuz M4'te; hiçbir kural bunu kullanmıyor.

## Review Focus

1. Haftalık limit tam %69 ve %70, `est` tam 30 ve 31 dk: sınırın doğru tarafı. Test: Task 3.
2. Aynı limit penceresinde yoksayılan kart yeniden çıkmaz; pencere sıfırlanınca ya da tur sayısı artınca çıkar. Test: Task 5.
3. D2/D3/D4 verisi yok ya da bozuk (`null`, eksik alan, `est` yok, `area` boş): kural `[]` döner, uç nokta 200 verir. Test: Task 2, 3, 4, 6.
4. Kural 3'te yalnız başkasının abonelik hesabı kaldıysa: öneri çıkmaz. Test: Task 3.
5. Aynı sahipsiz görev için yerel push bir kez gider, her istekte yeniden gitmez. Test: Task 6.

---

### Task 1: SDD defterinden düzeltme turu sayısı

**Files:**
- Modify: `server/lib/plan.js` (`readLedger`, ~satır 283-318; `module.exports`)
- Test: `server/__tests__/plan-ledger-rounds.test.js`

**Interfaces:**
- Produces: `readLedger(root: string, planFile: string) -> { done: Set<string>, open: Set<string>, found: boolean, last: string|null, fixRounds: Map<string, number> }` (artık export edilir). `fixRounds`: görev kimliği (küçük harf, örn. `"3a"`) -> en yüksek tur numarası. Eşleşen satır biçimi `Task <id>: fix round <n>[/<max>]`.

- [ ] **Step 1: Write the failing test.** Geçici dizinde `.superpowers/sdd/run1/plan-path` (plan dosyası yolu) ve `progress.md` yaz. İçerik: `Task 3a: dispatched`, `Task 3a: fix round 1/5 (3 addressed)`, `Task 3a: fix round 2/5`, `Task 4: complete`. Assertion'lar: `readLedger(root, planFile).fixRounds.get("3a") === 2`; `fixRounds.has("4") === false`; tur 2 sonra tur 1 satırı gelirse yine 2 (en yüksek); defter yoksa `fixRounds.size === 0` ve `found === false`.
- [ ] **Step 2: Run** `node --test server/__tests__/plan-ledger-rounds.test.js`. Expected: FAIL (`readLedger` export edilmiyor).
- [ ] **Step 3: Implement.** `readLedger` içindeki satır tarama döngüsüne ikinci bir `matchAll(/(?<![\w-])Task ([0-9]+[a-z]?): fix round (\d+)/gi)` ekle, `Math.max` ile Map'e yaz; erken dönüşteki `{ done, open, found, last }` nesnesine de boş `fixRounds` ekle; `readLedger`'ı `module.exports`'a ekle.
- [ ] **Step 4: Run** aynı test + `node --test server/__tests__/plan*.test.js`. Expected: PASS, eski plan testleri bozulmadı.
- [ ] **Step 5: Commit**

```bash
git add server/lib/plan.js server/__tests__/plan-ledger-rounds.test.js
git commit -m "feat(plan): SDD defterinden düzeltme turu sayısını oku"
```

---

### Task 2: Öneri biçimi ve kural 1 (düzeltme turu) ile kural 5 (sahipsiz görev)

**Files:**
- Create: `server/lib/suggestions/rules.js`
- Test: `server/__tests__/suggestion-rules.test.js`

**Interfaces:**
- Produces (bu görevde tanımlanır, sonraki görevler kullanır):
  - `DEFAULT_THRESHOLDS = { fixRounds: 2, weeklyPct: 70, smallEstMs: 30 * 60_000, fiveHourPct: 85, repeatFindings: 3 }`
  - `MODEL_LADDER = ["haiku", "sonnet", "opus"]` (benim kararım: kaba kademe; eşleşme model adında alt dizgi ile; kullanıcı onayı bekler)
  - `type TaskFacts = { id: string, owner: string|null, state: string, estimate_ms: number|null, area: string[], fixRounds: number|null, model: string|null, stale: boolean, lastActivityAt: string|null }` (`id` plan görev kimliği ya da issue numarası dizgesi)
  - `type Suggestion = { id: string, rule: "fix-rounds"|"weekly-local"|"five-hour-switch"|"repeat-finding"|"stale-task", subject: string, audience: ("owner"|"leader")[], titleKey: string, params: object, signature: string }`. `id = rule + ":" + subject`; `signature` yoksayma anahtarının değişen kısmı (bkz. Task 5).
  - `ruleFixRounds(tasks: TaskFacts[], t = DEFAULT_THRESHOLDS) -> Suggestion[]`
  - `ruleStaleTask(tasks: TaskFacts[]) -> Suggestion[]`

Kural 1: `fixRounds >= t.fixRounds` ve `state` "mine"/"taken"/"review" ise kart; `params = { task: id, rounds, from: model, to: nextModel }`, `to` = `MODEL_LADDER` içinde `model`'in bir üstü, `model` bilinmiyorsa ya da en üstteyse `null` (kart yine çıkar, "daha güçlü model dene" genel metniyle; en üstteyse çıkmaz). `signature = String(rounds)`. Kural 5: `stale === true` ise kart, `audience: ["owner","leader"]`, `signature = lastActivityAt`.

- [ ] **Step 1: Write the failing test.**

```js
const r = require("../lib/suggestions/rules");
const task = (o) => ({ id: "3a", owner: "ben", state: "mine", estimate_ms: null, area: [],
  fixRounds: null, model: "sonnet", stale: false, lastActivityAt: null, ...o });

test("1 fix round: no card, 2: card with next model", () => {
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: 1 })]), []);
  const [s] = r.ruleFixRounds([task({ fixRounds: 2 })]);
  assert.equal(s.rule, "fix-rounds");
  assert.equal(s.params.to, "opus");
  assert.equal(s.signature, "2");
});
test("fix rounds: unknown model still suggests; top model and missing data do not", () => {
  assert.equal(r.ruleFixRounds([task({ fixRounds: 3, model: null })])[0].params.to, null);
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: 3, model: "opus" })]), []);
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: null })]), []);
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: 5, state: "open" })]), []);
});
test("stale task: owner and leader", () => {
  assert.deepEqual(r.ruleStaleTask([task({ stale: false })]), []);
  const [s] = r.ruleStaleTask([task({ stale: true, lastActivityAt: "2026-12-06T08:00:00Z" })]);
  assert.deepEqual(s.audience, ["owner", "leader"]);
  assert.equal(s.titleKey, "suggestions.staleTask");
});
```

- [ ] **Step 2: Run** `node --test server/__tests__/suggestion-rules.test.js`. Expected: FAIL (modül yok).
- [ ] **Step 3: Implement** yukarıdaki sabitler, `ruleFixRounds`, `ruleStaleTask` `server/lib/suggestions/rules.js` içinde; `titleKey` değerleri `suggestions.fixRounds`, `suggestions.staleTask` (`cockpit` ad alanında, karar D5-9).
- [ ] **Step 4: Run** aynı test. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add server/lib/suggestions/rules.js server/__tests__/suggestion-rules.test.js
git commit -m "feat(oneri): kural 1 (düzeltme turu) ve kural 5 (sahipsiz görev)"
```

---

### Task 3: Kural 2 (haftalık limit, yerel model) ve kural 3 (5 saatlik limit, hesap değiştir)

**Files:**
- Modify: `server/lib/suggestions/rules.js`
- Modify: `server/__tests__/suggestion-rules.test.js`

**Interfaces:**
- Consumes: `TaskFacts`, `Suggestion`, `DEFAULT_THRESHOLDS` (Task 2).
- Produces:
  - `type Window = { used_percent: number, resets_at: number } | null` (`getLimits()` biçimi, `resets_at` saniye)
  - `type AccountFacts = { id: string, provider: string, kind: "subscription"|"api"|"local", ownerIsMe: boolean, active: boolean, five_hour: Window, seven_day: Window }` (D2 hesap kaydı bunu sağlar; D2 yokken `inputs.js` `getLimits()`'ten her sağlayıcı için tek aktif abonelik hesabı üretir, `ownerIsMe: true`, ve başka hesap yoktur)
  - `type LocalModel = { id: string }` (D2 keşfi; yoksa `[]`)
  - `ruleWeeklyLocal(tasks: TaskFacts[], accounts: AccountFacts[], localModels: LocalModel[], t = DEFAULT_THRESHOLDS) -> Suggestion[]`
  - `ruleFiveHourSwitch(accounts: AccountFacts[], t = DEFAULT_THRESHOLDS) -> Suggestion[]`

Kural 2: aktif abonelik hesabının `seven_day.used_percent >= t.weeklyPct` ve görev küçükse (`estimate_ms != null && estimate_ms <= t.smallEstMs` ve `area.length === 1` ve alan glob içermiyor: `*`, `?`, `[` yok) ve `localModels.length > 0` ise görev başına kart (`state` "mine"/"taken"); `params = { task, model: localModels[0].id, percent }`. Limit rahatsa, `est` yoksa, alan boş/çok/glob ise kart yok ("tek dosya bilinmiyorsa küçük sayılmaz", benim kararım). `signature = String(seven_day.resets_at)`.

Kural 3: `active && kind === "subscription" && five_hour.used_percent >= t.fiveHourPct` ise aynı `provider` içinde aday ara: `kind === "api"` her zaman aday, `kind === "subscription"` yalnız `ownerIsMe` ise; `active` olan hariç. Aday yoksa kart yok. `params = { provider, percent, to: candidate.id }`, `signature = String(five_hour.resets_at)`.

- [ ] **Step 1: Write the failing test.** Yardımcı `acct(o)` ve `local = [{id:"qwen3.6:latest"}]` ile:
  - haftalık 69 -> `[]`, 70 -> 1 kart (`params.model === "qwen3.6:latest"`).
  - `estimate_ms` 30 dk -> kart, 31 dk -> `[]`; `estimate_ms: null` -> `[]`; `area: ["a.js","b.js"]` -> `[]`; `area: ["src/**"]` -> `[]`; `area: ["a.js"]` -> kart.
  - `localModels: []` -> `[]`; `seven_day: null` -> `[]`.
  - 5 saatlik 84 -> `[]`, 85 -> kart (aday: aynı sağlayıcıdan `api` hesabı, `ownerIsMe` false olsa da).
  - Aday yalnız `{kind:"subscription", ownerIsMe:false}` -> `[]`; aday `{kind:"subscription", ownerIsMe:true, active:false}` -> kart, `params.to` onun kimliği; farklı sağlayıcının hesabı aday sayılmaz; `five_hour: null` -> `[]`.
- [ ] **Step 2: Run** `node --test server/__tests__/suggestion-rules.test.js`. Expected: FAIL (fonksiyonlar yok).
- [ ] **Step 3: Implement** `ruleWeeklyLocal` ve `ruleFiveHourSwitch` `rules.js` içinde; `titleKey`: `suggestions.weeklyLocal`, `suggestions.fiveHourSwitch`. Küçük görev denetimi için dosya içi yardımcı `isSmall(task, t)`.
- [ ] **Step 4: Run** aynı test. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add server/lib/suggestions/rules.js server/__tests__/suggestion-rules.test.js
git commit -m "feat(oneri): kural 2 (haftalık limit, yerel model) ve kural 3 (5 saatlik limit)"
```

---

### Task 4: Kural 4 (gözden geçirenin tekrarlayan hatası)

**Files:**
- Modify: `server/lib/suggestions/rules.js`
- Modify: `server/__tests__/suggestion-rules.test.js`

**Interfaces:**
- Consumes: `Suggestion`, `DEFAULT_THRESHOLDS`.
- Produces:
  - `type Finding = { owner: string|null, taskId: string, kind: string, at: string }` (D4 gözden geçiren bulgusu; `kind` hata türü etiketi. D4 yokken `[]`)
  - `ruleRepeatFinding(findings: Finding[], t = DEFAULT_THRESHOLDS) -> Suggestion[]`

Kural: bulgular (`owner`, `kind`) çiftine göre gruplanır; `owner` null olanlar atlanır; grup boyutu `>= t.repeatFindings` ise sahibine kart (`subject = owner + "/" + kind`, `params = { owner, kind, count }`, `signature = String(count)`). Pencere yok (benim kararım: sayı oturumlar arası birikir; yoksayılan kart sayı artınca yeniden çıkar).

- [ ] **Step 1: Write the failing test.** Aynı `owner`+`kind` 2 bulgu -> `[]`, 3 -> 1 kart `params.count === 3`; 2 bulgu "null-check" + 2 bulgu "naming" (sahip aynı) -> `[]`; `owner: null` üç kez -> `[]`; boş dizi -> `[]`; 4 bulgu -> `signature === "4"`.
- [ ] **Step 2: Run** `node --test server/__tests__/suggestion-rules.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `ruleRepeatFinding`; `titleKey: "suggestions.repeatFinding"`.
- [ ] **Step 4: Run** aynı test. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add server/lib/suggestions/rules.js server/__tests__/suggestion-rules.test.js
git commit -m "feat(oneri): kural 4 (tekrarlayan gözden geçirme bulgusu)"
```

---

### Task 5: Yoksayma kaydı

**Files:**
- Create: `server/lib/suggestions/store.js`
- Test: `server/__tests__/suggestion-store.test.js`

**Interfaces:**
- Produces:
  - `dismiss(s: Suggestion, now?: number) -> void`
  - `isDismissed(s: Suggestion) -> boolean`
  - `history() -> { id: string, signature: string, dismissed_at: number }[]` (en yeni önce)
  - `markNotified(id: string, signature: string) -> boolean` (ilk çağrıda `true`, aynı çifte sonra `false`)
  - Dosya: `path.join(process.env.AI_COCKPIT_HOME || path.join(os.homedir(), ".ai-cockpit"), "suggestions.json")` (`community.json` ile aynı kök deseni). Bozuk/eksik dosya boş sayılır.

Yoksayma kalıcılığı (benim kararım): sunucu tarafı dosya, anahtar `id + "|" + signature`. Bu yüzden kart, imzası değişince (limit penceresi sıfırlandı, tur sayısı arttı, bulgu sayısı arttı) yeniden çıkar; imza aynıyken yenilemede çıkmaz. Tarayıcı depolaması kullanılmaz (iki cihazdan açılan kokpit aynı yoksayma durumunu görür).

- [ ] **Step 1: Write the failing test** (`AI_COCKPIT_HOME` geçici dizin): `dismiss(s)` sonrası `isDismissed(s) === true`; aynı `id`, farklı `signature` -> `false`; yeni modül örneği yüklendiğinde (dosyadan) hâlâ `true`; bozuk JSON dosyası -> `isDismissed` `false`, çökmez; `history()[0].id === s.id`; `markNotified("a","1")` `true`, ikinci çağrı `false`, `markNotified("a","2")` `true`.
- [ ] **Step 2: Run** `node --test server/__tests__/suggestion-store.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `store.js`; her çağrıda dosyayı okuyup yazar (çağrı sıklığı düşük), yazma `fs.mkdirSync(..., {recursive:true})` + `writeFileSync`.
- [ ] **Step 4: Run** aynı test. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add server/lib/suggestions/store.js server/__tests__/suggestion-store.test.js
git commit -m "feat(oneri): yoksayma ve bildirim kaydı"
```

---

### Task 6: Girdi toplama, uç nokta ve yerel push

**Files:**
- Create: `server/lib/suggestions/inputs.js`
- Create: `server/routes/suggestions.js`
- Modify: `server/index.js` (satır ~109: `app.use("/api/suggestions", require("./routes/suggestions"));`; ayrıca 5 dakikalık süpürme, `startClaudeUsagePoll` çağrısının yanında)
- Test: `server/__tests__/suggestions-route.test.js`

**Interfaces:**
- Consumes: kurallar (Task 2-4), `store` (Task 5), `readLedger`/`branchTask` (`server/lib/plan.js`), `community.readConfig`/`community.board` (`server/lib/community.js`), `getLimits` (`server/lib/usage-limits.js`), `sendPushToAll(db, title, body)` (`server/lib/push.js`).
- Produces:
  - `tasksFromBoard(board: {tasks: object[]}, fixRounds: Map<string, number>, models?: Map<string, string>) -> TaskFacts[]` (saf; `board.tasks[i]` alanları `number, assignees, state, estimate_ms, area, branch, stale, last_activity_at`; plan kimliği `branchTask(branch)`; `models` D3 sağlar, yoksa `model: null`; `owner` = `assignees[0] || null`)
  - `accountsFromLimits(limits: ReturnType<getLimits>) -> AccountFacts[]` (saf; D2 yokken yedek)
  - D2 gelince: `accountsFromRegistry(listAccounts())` (saf) D2 `Account`'u `AccountFacts`'e çevirir: `type` `"api_key"` -> `kind: "api"`, `"subscription"` -> `"subscription"`, `"local"` -> `"local"`; abonelik pencereleri `getLimits()`'ten eşlenir. D4 gelince: D4 bulgusunun `type` alanı (`hata|guvenlik|test|talimat|stil`) `Finding.kind` olur, sahibi görevin `assignees[0]`'ı.
  - `collect(deps?: { accounts?: AccountFacts[], localModels?: LocalModel[], findings?: Finding[], models?: Map }) -> Promise<{ tasks, accounts, localModels, findings }>`; D2/D3/D4 modülleri geldiğinde onların çıktıları `deps` ile ya da `collect` içinde yüklenir; yokken `accounts` = `accountsFromLimits(getLimits())`, `localModels` = `[]`, `findings` = `[]`.
  - `evaluate(facts) -> Suggestion[]` (beş kuralı birleştirir, `isDismissed` ile süzer)
  - `GET /api/suggestions` -> `{ items: Suggestion[], history: [...] }` (200; girdi toplama patlarsa `{items: [], history: []}`)
  - `POST /api/suggestions/dismiss` gövde `{ id, signature }` -> 200 `{ ok: true }`; id/signature yoksa 400. Yalnız şu an üretilen bir `id`+`signature` çifti yoksayılabilir, değilse 404 (rastgele yazma yok).

Yerel push: süpürme `evaluate` sonucundaki `stale-task` kartları için `markNotified` `true` dönerse `sendPushToAll(db, title, body)` çağırır (başlık/gövde düz, sahip ve "lidere bildirildi" ibaresi; merkezden lidere gönderim M2).

- [ ] **Step 1: Write the failing test.** `tasksFromBoard`: `branch: "task/3a-x"` + `fixRounds` `Map([["3a", 2]])` -> `TaskFacts.fixRounds === 2`, `id === "3a"`; dalı olmayan görev `fixRounds: null`. `accountsFromLimits({claude:{five_hour:{used_percent:85,resets_at:9e9},seven_day:null},codex:null})` -> tek `claude` hesabı, `kind: "subscription"`, `active: true`, `ownerIsMe: true`. `evaluate` uçtan uca: 85'lik pencere + başka hesap yok -> kart yok (kural 3 aday bulamaz, review focus 4); `stale` görev -> bir kart; `dismiss` sonrası `GET` onu döndürmez, `history` içerir; bilinmeyen `id` ile `POST dismiss` -> 404; gövdesiz -> 400. `collect` hata fırlatırsa `GET` 200 ve boş `items`. Push testi: `sendPushToAll` stub'lanır; süpürme iki kez çalışınca stub bir kez çağrılır.
- [ ] **Step 2: Run** `node --test server/__tests__/suggestions-route.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `inputs.js` (`tasksFromBoard`, `accountsFromLimits`, `collect`, `evaluate`), `routes/suggestions.js` (mevcut `routes/community.js` içindeki `wrap` desenine uy), `index.js` bağlantısı ve süpürme (`setInterval` 5 dk, `unref()`).
- [ ] **Step 4: Run** aynı test + `node --test server/__tests__/*.test.js`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add server/lib/suggestions/inputs.js server/routes/suggestions.js server/index.js server/__tests__/suggestions-route.test.js
git commit -m "feat(oneri): girdi toplama, /api/suggestions ve sahipsiz görev bildirimi"
```

---

### Task 7: Ekran taslağı ve onay (kod yok)

**Files:**
- Create: `docs/superpowers/specs/2026-12-06-d5-oneriler-taslak.html` (karar D5-9; tek dosya, statik; mevcut kokpit görsel diliyle: aynı CSS değişkenleri, Community sayfasıyla aynı kart gölgesi/ikon seti)

- [ ] **Step 1:** İki ekranı çiz: (a) Community sayfasının üstünde en çok 3 kartlık şerit, "ve N öneri daha" bağlantısıyla; (b) "Öneriler" sayfası: etkin kartlar ve altında "Geçmiş" (yoksayılanlar, tarih). Her kartın beş kural için metni, tek eylemi "Gördüm" (kapatır; uygulama düğmesi yok), sağ üstte kural etiketi.
- [ ] **Step 2:** Kararlar verildi (D5-1, D5-3, D5-4): şerit + sayfa, rozet yok, kural 4 yalnız sahibine, kademe haiku/sonnet/opus.
- [ ] **Step 3:** Onay Fable'da (kullanıcı vekili); kararlar dosyasına yazılır.
- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-12-06-d5-oneriler-taslak.html
git commit -m "docs(oneri): öneri kartı ekran taslağı"
```

---

### Task 8: Kart arayüzü

**Files:**
- Create: `client/src/components/SuggestionCard.tsx`
- Create: `client/src/pages/Suggestions.tsx`
- Modify: `client/src/pages/Community.tsx` (üst şerit; Task 7 onayına göre)
- Modify: `client/src/App.tsx` (`<Route path="suggestions" element={<Suggestions />} />`, `community` yolunun yanına)
- Modify: `client/src/components/Sidebar.tsx` (satır ~116 civarı `{ to: "/suggestions", icon: Lightbulb, key: "nav:suggestions" }`)
- Modify: `client/src/lib/api.ts` (`getSuggestions()`, `dismissSuggestion(id, signature)`), `client/src/lib/types.ts` (`Suggestion`)
- Modify: `client/src/i18n/locales/*/cockpit.json` (`suggestions.*`, karar D5-9; `tr` asıl, diğerleri İngilizce) ve `nav.json` anahtarı
- Test: `client/src/pages/__tests__/Suggestions.test.tsx`, `client/src/components/__tests__/SuggestionCard.test.tsx`

**Interfaces:**
- Consumes: `GET/POST /api/suggestions` (Task 6).
- Produces: `SuggestionCard({ s: Suggestion, onDismiss: (s: Suggestion) => void })`; `titleKey` + `params` ile i18n metni; `audience` içinde `leader` varsa "lidere bildirildi" notu.

- [ ] **Step 1: Write the failing test.** `Suggestions.test.tsx`: mock `getSuggestions` iki kart + bir geçmiş satırı döndürür; iki kart başlığı ve "Geçmiş" bölümü görünür; "Gördüm" tıklanınca `dismissSuggestion(id, signature)` çağrılır ve kart listeden kalkar; boş listede boş durum metni. `SuggestionCard.test.tsx`: `stale-task` kartında "lidere bildirildi" notu var, `fix-rounds` kartında yok; uygulama (kabul/uygula) düğmesi hiçbir kartta yok (`queryByRole("button", {name: /uygula|apply/i})` null).
- [ ] **Step 2: Run** `cd client && npx vitest run src/pages/__tests__/Suggestions.test.tsx src/components/__tests__/SuggestionCard.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** bileşenleri, rotayı, kenar çubuğu girdisini, api fonksiyonlarını, i18n anahtarlarını (beş kuralın `titleKey`'leri: `suggestions.fixRounds`, `weeklyLocal`, `fiveHourSwitch`, `repeatFinding`, `staleTask`) ve Community şeridini. Mevcut `Community.test.tsx` anlık görüntüsü değişirse güncelle ve farkı gözden geçir.
- [ ] **Step 4: Run** `cd client && npx tsc --noEmit -p . && npx vitest run`. Expected: PASS (i18n anahtar eşitliği testi dahil).
- [ ] **Step 5: Commit**

```bash
git add client/src
git commit -m "feat(oneri): öneri kartları sayfası ve Community şeridi"
```

---

## Self-review notu

- Spec kapsamı: beş kural Task 2-4, yoksayılabilir kart ve "uygulanmaz" Task 5-8, "lidere bildir" yerel düzeyde Task 6 (merkez M2).
- Tür tutarlılığı: `TaskFacts`, `AccountFacts`, `Finding`, `Suggestion` tek yerde (Task 2-4) tanımlı, Task 6 aynı adları kullanır.

## Kullanıcının karar vermesi gerekenler (hepsi karara bağlandı: `docs/superpowers/decisions/2026-12-06-d2-d5-fable-kararlari.md`)

1. `MODEL_LADDER` kademesi ve kural 1'in model bilinmediğinde genel kart çıkarması (benim kararım).
2. Yoksayma kalıcılığı: sunucu dosyası, imza değişince yeniden çıkar (benim kararım); yerleşim: Community şeridi + ayrı sayfa (benim kararım, Task 7'de onay).
3. Kural 4 "aynı tür" sayımı: sahip + `kind`, zaman penceresiz (D4'ün `kind` etiket kümesi netleşince daraltılır).
4. "Tek dosya" yorumu: tek ve glob içermeyen `Alan` girdisi; `est` veya alan yoksa küçük sayılmaz.
5. Lidere bildirim merkezden (M2) gidecek; o zamana kadar yalnız yerel push ve kart notu.
6. Limit `used_percent` değerinin 0-100 ölçeğinde olduğu varsayımı (`claudeUsageToLimits` ve Codex kaydı doğrulanmalı).
