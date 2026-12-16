# Model yönlendirme ve ajan döngü tespiti

Tarih: 2026-12-16. Durum: onaylandı (Fable onayı, kullanıcının yetkisiyle).

## Amaç ve neden

Kullanıcının sözü: "claude, yerel ai, openai gibi modeller eklenince routingi ai-cocpit yapabilsin. Yerel ajan loopa girerse falan ai-cocpit yonlendirme yapabilsin."

Kokpitte birden çok model var: Claude, yerel Ollama/LM Studio modelleri ve Codex üzerinden OpenAI modelleri. Bir işin hangi modelle başlayacağına kokpit karar vermeli. Bir koşu döngüye girerse kokpit bunu görüp koşuyu durdurmalı ve işi başka bir modele vermeli. Döngüye en çok yerel modeller girer, ama yerel modeli kullanmak hem maliyeti düşürür hem veriyi makinede tutar. Bu yüzden tasarımın genel ölçütü şudur: yerel modeli en çok kullanan ve geliştiren seçenek seçilir. Yerel model zincirde önce gelir, devretme notları onun hatalarından ders çıkarmaya yarar ve başarısı ölçülür.

Bu, kullanıcı yönetimi fazından sonra gelen ikinci faz (`2026-12-16-kullanici-yonetimi-design.md` bu konuyu hedef dışı bırakmıştı).

## Karar kaynakları

- **Kullanıcı kararı:** kullanıcı açıkça seçti.
- **Fable kararı:** kullanıcı, kalan tasarım sorularının "yerel modeli en iyi geliştirecek şekilde" Fable modeline sorulmasını istedi. Bu maddeler Fable'ın kararıdır.
- **Uygulayıcı kararı:** ne yapılacağını değiştirmeyen küçük ayrıntılar.

## Bugünkü durum

- `server/lib/model-registry.js`: `~/.ai-cockpit/models.json` içinde API anahtarlı ve yerel hesaplar tutulur, abonelikler okunurken türetilir. Diğer modüller kendi üst düzey anahtarlarını aynı dosyada tutar.
- `server/lib/repo-label.js`: proje başına `cloud-ok` ya da `local-only` etiketi tutulur. `enforceLabel(cwd, provider)` bulut ajanını yalnız yerel projede reddeder (ELABEL).
- `server/lib/local-claude.js`: `ollama:<ad>` modeli, Claude CLI'ı yerel Ollama'ya yönlendirerek çalıştırır. Bu koşu ayrı bir `CLAUDE_CONFIG_DIR` kullandığı için hook olayı üretmez.
- `server/lib/local-models.js`: Ollama ve LM Studio keşfi.
- `server/lib/run-spawner.js` (claude ve ollama), `codex-run-spawner.js`, `cursor-run-spawner.js`: Run Agent koşularını başlatır. Her biri `run_stream` ile zarf yayınlar ve `killRun(id)` sunar. Claude zarfları stream-json biçimindedir (assistant içinde `tool_use`, user içinde `tool_result`, sonda `result`).
- `server/lib/flows/agents.js`: akışların Claude adımları `run-spawner` üzerinden çalışır. Codex adımları yalnız log dosyasına yazar, zarf yayınlamaz.
- `server/routes/run.js`: `POST /api/run` sağlayıcıyı ve modeli alır, `ollama:` modelini çözer, etiketi uygular, başlatıcıyı çağırır.
- `server/lib/alerts.js`: kural tabanlı uyarı motoru. Kural türleri: `event_pattern`, `inactivity`, `status_duration`, `token_threshold`. Uyarılar `alert_events` tablosuna yazılır, `alert_triggered` olarak yayınlanır, push bildirimi gider.
- `scripts/hook-handler.js`: hook olaylarını gönderir ve beklemez. Terminal oturumlarını engelleyemez.
- `server/lib/ccr.js`: Claude Code Router için sağlayıcı yapılandırması üretir. Bu faz onu kullanmaz.

## Hedefler

1. Run Agent ve akış koşularında model "otomatik" seçilirse kokpit, kural tablosuna bakıp bir model zinciri seçer.
2. Kokpit koşusunda döngü tespit edilirse koşu durdurulur ve iş zincirdeki sonraki halkaya otomatik devredilir.
3. Terminal oturumunda döngü tespit edilirse uyarı çıkar. Uyarıda "kokpitte yerel modelle başlat" bağlantısı bulunur.
4. Her halka denemesinin sonucu kaydedilir. Yerel modelin hangi projede ve hangi koşu türünde işi bitirdiği görünür.
5. Yerel model aynı projedeki önceki döngü nedenlerini ipucu olarak alır.

## Hedef dışı

- Claude Code Router ya da Headroom üzerinden istek düzeyinde yönlendirme.
- Terminal oturumlarını durdurmak ya da yönlendirmek. Hook'lar engellemeyen yapıda kalır.
- Akışların Codex adımlarında döngü tespiti, çünkü bu adımlar zarf yayınlamıyor. Akışların Claude ve Ollama adımları kapsamdadır.
- Prompt içeriğine göre otomatik sınıflandırma ve anahtar kelimeyle kural eşleme.
- Model indirme ya da yazılım kurulumu. Kokpit yalnız kurulu ve çekilmiş modelleri kullanır.
- Konuşma özeti çıkarmak için ek model çağrısı.

## Kabul edilmeyecek sonuçlar

- Kullanıcının elle seçtiği model sessizce başka bir modelle değiştirilirse.
- `local-only` projede herhangi bir yoldan bulut modeli çalışırsa.
- Döngü bekçisi hook alımını ya da koşu akışını yavaşlatır veya hata fırlatırsa.
- Hiç yönlendirme kuralı tanımlanmamış kurulumda bugünkü Run Agent davranışı değişirse. "Otomatik" model seçeneği eklenir, varsayılan ise bugünkü seçim kalır.

## Yaklaşım

**Kullanıcı kararı + Fable kararı: A, yönlendirme kokpitin içinde.** Kurallar `models.json` içinde ayrı bir `routing` anahtarında tutulur. Mevcut başlatıcılar kullanılır.

- Döngü bekçisi kokpit koşularında koşunun zarflarını okur. Hook kullanılmaz, çünkü yerel koşular hook üretmez.
- Terminal oturumlarında bekçi hook olaylarını okur.

Elenen yollar:

- **B, Claude Code Router geçidi.** Kurulum ister, yalnız Claude'u kapsar, koşu türünü ve projeyi bilmez. Devretme yine kokpitte yazılmak zorunda kalır.
- **C, Headroom vekilinde istek düzeyinde model değişimi.** Konuşmanın ortasında model değişince bağlam uyumsuz kalır. Yerel koşular bu vekilden zaten geçmiyor.

## Tasarım

### 1. Halka ve zincir

Halka, `sağlayıcı:model` biçiminde bir dizedir: `ollama:qwen3`, `claude:sonnet`, `claude:opus`, `codex:gpt-5`, `cursor:<model>`.

- `ollama:` halkası `run-spawner` ile çalışır (`provider: "claude"`, `model: "ollama:<ad>"`).
- `claude:x` halkası `run-spawner` ile `model: x` olarak çalışır.
- `codex:x` halkası `codex-run-spawner` ile, `cursor:x` halkası `cursor-run-spawner` ile çalışır.

Zincir, halkaların sıralı listesidir.

### 2. Kural tablosu

**Kullanıcı kararı:** sıralı kurallar, her kural bir zincir seçer, ilk eşleşen kazanır.
**Fable kararı:** eşleme alanları yalnız iki tanedir:

- `project`: `repoKey(cwd)`. Boşsa her projeye uyar.
- `run_kind`: `headless`, `conversation` ya da `flow_step`. Boşsa her türe uyar.

`models.json` şeması:

```json
{
  "routing": {
    "local_model": "qwen3",
    "default_chain": ["ollama:@local", "ollama:@local", "claude:sonnet"],
    "rules": [
      { "id": "r1", "project": "/path/to/repo", "run_kind": "flow_step", "chain": ["ollama:@local", "claude:sonnet"] }
    ],
    "loop": { "repeat_window": 10, "repeat_count": 3, "error_repeat": 3, "idle_minutes": 15, "idle_tokens": 200000 },
    "max_handoffs": 3
  }
}
```

`ollama:@local`, `local_model` alanındaki model adına çözülür.

**Fable kararı, varsayılan zincir:** `ollama:@local`, aynı halka bir kez daha (döngü notuyla), `claude:sonnet`. `claude:opus` varsayılanda yoktur, yalnız kuralla eklenir: iki yerel deneme ve sonnet döngüye girdiyse iş büyük olasılıkla kötü tanımlıdır, dur ve uyar daha ucuzdur. Bulut halkaları için ayrıca maliyet tavanı yoktur; sınır bekçi, `max_handoffs` ve proje etiketidir.

**Fable kararı, yapılandırma yokken:** `routing` anahtarı hiç yoksa `model: "auto"` bu yerleşik varsayılan zincirle çalışır, 400 dönmez. `local_model` boşsa ya da çekili değilse arayüz kurulum uyarısı gösterir: Yönlendirme sekmesinde ve Run Agent'taki "Otomatik" seçeneğinin yanında tek satır. Uyarı olmazsa otomatik koşular sessizce buluta gider.

- Yerel halkayı tekrar etmek yeni kod gerektirmeden yerel modele ikinci bir şans verir ve notun işe yarayıp yaramadığını ölçer.
- Codex varsayılan zincirde yoktur, kuralla eklenir.
- `local_model` otomatik seçilmez, Yönetici yazar.

**Halka atlama:**

- Ollama kapalıysa ya da model çekili değilse (`resolveLocalModel` hata verirse) halka atlanır ve sonuç `unavailable` olarak kaydedilir.
- Bulut halkası `enforceLabel` ile aynı yoldan denetlenir: `local-only` projede, `enforceUnlabeled` açıksa etiketsiz projede de atlanır. Sonuç `unavailable` olarak kaydedilir. `ollama:` halkası bu denetime girmez (bugün `run.js` yerel modeli çözünce `enforceLabel` çağırmıyor).
- `flow_step` türünde `codex:` ve `cursor:` halkaları `unavailable` olarak atlanır (Fable kararı). Akış Claude adımları yalnız `run-spawner` kullanır; akışa yeni başlatıcı bağlamak kapsamı büyütür.
- Atlamadan sonra hiç halka kalmazsa koşu başlamaz. Yalnız yerel projede bunun hatası mevcut ELABEL hatasıdır.

### 3. Koşu başlatma

- `POST /api/run` gövdesine `model: "auto"` değeri eklenir.
- `"auto"` geldiğinde `routing.resolve({ cwd, run_kind })` zinciri döner ve ilk uygun halka başlatılır.
- `run_kind` değeri gövdedeki `mode` alanından gelir. Akış koşuları için `flow_step` kullanılır.
- Akış adımında `model: "auto"` yazılabilir. Akış motoru bu değeri aynı çözümleyiciye verir.
- Koşu kaydında şunlar tutulur: kök koşu kimliği, halka sırası, zincir ve "elle seçildi mi" bilgisi. Bunlar handle'da ve `routing_outcomes` tablosunda durur, mevcut `dashboard_runs` şeması değişmez.
- `"auto"` dışında bir model gelirse bugünkü yol aynen çalışır.
- `POST /api/run` yanıtına ve koşu okuma yanıtına eklemeli iki alan gelir: `rootRunId` ve `handedOffTo` (Fable kararı). WebSocket dinlemeyen çağıranlar (ccam, MCP) zinciri bunlarla izler. Mevcut alanlar değişmez.

### 4. Döngü bekçisi

Yeni modül: `server/lib/loop-detector.js`. Saf bir sınıftır, akışa dokunmaz. Girdi olarak olay adı verilen şu yapıyı alır:

```
{ tool, inputKey, error, tokens, fileChanged }
```

- `inputKey`: araç girdisinin kararlı JSON'unun özeti (hash).
- `error`: hata metninin ilk 200 karakteri.

Sonuç olarak `null` ya da `{ reason, detail }` döner.

**Kullanıcı kararı, üç ölçüt.** Eşikler `routing.loop` alanından ayarlanır:

1. `repeat`: son `repeat_window` araç çağrısının en az `repeat_count` tanesinde araç adı ve `inputKey` aynı. Başarılı bir dosya değişikliği pencereyi sıfırlar; yoksa "düzenle, test et" döngüsü sağlıklı koşuyu öldürür (Fable kararı, kullanıcı ölçütünü daraltır).
2. `error`: aynı hata metni art arda `error_repeat` kez dönmüş.
3. `idle`: son `idle_minutes` dakikada en az `idle_tokens` token harcanmış ve hiç dosya değişikliği olmamış. Dosya değişikliği `Edit`, `Write`, `MultiEdit` ya da `NotebookEdit` başarıyla dönünce sayılır.

**Fable riski, uygulandı:** `idle` ölçütü koşu salt okunur modda (`permissionMode: "plan"`) çalışıyorsa kapalıdır. Plan, inceleme ve araştırma koşularında yanlış alarm verir.

**Bağdaştırıcılar:**

- Claude/Ollama stream-json zarfları:
  - assistant `tool_use` bloğundan `tool` ve `inputKey` çıkar.
  - user `tool_result` bloğu `is_error` ise `error` çıkar.
  - `usage` alanlarından `tokens` çıkar. Ollama sıfır verebilir; o zaman `idle` ölçütü yalnız token gelirse çalışır.
  - Bu bağdaştırıcı `run-spawner` içinde zarf işlenen yere bağlanır.
- Cursor zarfları: tool call olayları aynı yapıya çevrilir. Biçim uygulamada doğrulanır. Çevrilemeyen zarf yok sayılır.
- Codex Run Agent zarfları: komut ve işlev çağrısı olayları çevrilir. Biçim uygulamada doğrulanır. Çevrilemezse Codex koşusunda bekçi kapalı kalır ve durum loglanır.
- Terminal hook olayları: `PreToolUse` olayından `tool` ve `inputKey`, `PostToolUse` hatasından `error` çıkar. Oturum başına bir bekçi tutulur. Bu bağdaştırıcı `alerts.evaluateEvent` çağrısının yanına bağlanır. Terminalde `idle` ölçütü yalnız hook olayında token bilgisi varsa çalışır; yoksa `repeat` ve `error` çalışır (uygulayıcı kararı, hook yolu sabit iş kalsın diye transkript okunmaz).

Her halka sayaçları sıfır yeni bir bekçi örneğiyle başlar (uygulayıcı kararı); yoksa devreden koşu ilk adımda yeniden tetiklenebilir.

Bekçinin hiçbir yolu hata fırlatmaz. İçerideki her hata yakalanır ve loglanır.

### 5. Döngü tespit edilince

**Kokpit koşusu, Kullanıcı kararı: otomatik devretme.**

1. Yönlendirici önce halefi eşzamanlı olarak kaydeder (`routing.successor(runId)`), sonra `killRun(id)` çağrılır. Eski koşu `killed` durumunda kalır; yeni durum değeri eklenmez (Fable kararı, `Run.tsx`, `types.ts`, Tabby ve `session-liveness.js` tüketicileri etkilenmesin diye). `routing_outcomes` satırına `outcome = loop` ve döngü nedeni yazılır.
2. Sonraki uygun halka aynı `cwd` içinde yeni bir oturumla başlatılır. Özgün koşunun `permissionMode`, `effort` ve `trust` ayarlarını aynen devralır; salt okunur koşu yazma iznine yükselmez (uygulayıcı kararı). Aynı `ownerUserId` ile damgalanır (`stampRun`); yoksa sahiplik ve onay denetimleri boşa düşer (Fable kararı). `--resume` kullanılmaz (Fable kararı). Yerel koşular ayrı yapılandırma klasörü kullandığı için oturum sağlayıcılar arasında taşınamaz.
3. Yeni istem, özgün görev ile bir devretme notundan oluşur (Fable kararı). Not şunları içerir:
   - önceki halka ve döngü ölçütü,
   - tekrarlanan araç ve girdi ya da hata metni (kırpılmış),
   - `git status --porcelain` çıktısı (en fazla 40 satır),
   - "Önce çalışma ağacını incele, aynı adımı tekrarlama." cümlesi.

   Araç çıktısından gelen her parça istemde tırnak içinde, veri olarak geçer.
4. Devretme `run_handoff` WebSocket mesajıyla yayınlanır. Bu, yeni bir mesaj türüdür, mevcut türler değişmez. Mesajda kök koşu, eski koşu, yeni koşu, halka ve neden bulunur. Koşu ekranı yeni koşuya geçer.
5. `max_handoffs` aşılırsa ya da zincir biterse koşu durur ve `loop` türünde bir uyarı çıkar.
6. Sonraki halka başlatılamazsa (eşzamanlılık sınırı ya da başka hata) sonuç `error` kaydedilir, zincir durur ve uyarı çıkar; sessiz kalmaz (Fable kararı).
7. Akış adımı zincirin son halkası bitene kadar tek adım sayılır (Fable kararı). `flows/agents.js` içindeki `runClaude` izleme döngüsü, handle bitmiş durumdaysa önce halefe bakar; halef varsa onu izlemeye geçer. Zaman aşımı sayacı tüm zincir için tektir, iptal o anki son halkayı öldürür. Bugün `killed` adımı başarısız sayıldığı için bu değişiklik gereklidir.

**Fable kararı, istisnalar:**

- **Elle seçilmiş model:** koşu durdurulmaz ve devredilmez. Yalnız tespit, uyarı ve kayıt (`loop_reason` dolu) çalışır. Yönlendirme yapılandırılmamış kurulumda elle koşuyu öldürmek davranış değişikliği olurdu (Fable kararı, ilk turdaki "durdur" kararını düzeltir).
- **`conversation` modu:** otomatik devretme yapılmaz, koşu durur ve uyarı çıkar. Kullanıcı canlı konuştuğu için iş yarıda başka modele geçmez.

**Terminal oturumu, Kullanıcı kararı: yalnız uyarı.** Mevcut uyarı motorunun eşleme, bekleme ve push yolu kullanılır. Bunun için yeni bir kural türü eklenir: `loop`. Yapılandırmasında `criteria` alanı (`["repeat","error","idle"]` alt kümesi) bulunur.

**Fable kararı:** uyarı ayrıntısında bir bağlantı bulunur. Bağlantı Run Agent'ı aynı `cwd` ve `model: "auto"` ön dolu olarak açar. Koşu otomatik başlamaz. `local_model` tanımlı değilse ya da çekili değilse bağlantı gösterilmez.

### 6. Yerel model başarısının ölçümü

**Fable kararı.** Yeni tablo `routing_outcomes`, `CREATE TABLE IF NOT EXISTS` ile oluşturulur. Mevcut tablolar değişmez.

| alan | anlam |
| --- | --- |
| id | birincil anahtar |
| root_run_id | zincirin ilk koşusu |
| run_id | bu halkanın koşusu (`unavailable` için boş) |
| link_index | halka sırası |
| link | `sağlayıcı:model` |
| project_key | `repoKey(cwd)` |
| run_kind | headless, conversation, flow_step |
| manual | elle seçildiyse 1 |
| outcome | completed, loop, error, killed, unavailable |
| loop_reason | repeat, error, idle ya da boş |
| loop_detail | döngüdeki araç adı ile girdi ya da hata özeti (en fazla 200 karakter) |
| duration_ms | süre |
| input_tokens, output_tokens | token |
| tool_calls | araç çağrısı sayısı |
| file_changed | 0 ya da 1 |
| owner_user_id | koşuyu başlatan (kullanıcı yönetimi fazıyla uyumlu) |
| started_at, ended_at | zaman |

`scopeFor` süzgeci bu tabloya da uygulanır. Kullanıcı yalnız erişebildiği projelerin satırlarını görür.

**Fable riski, uygulandı:** arayüzde bu oranın adı "tamamlama oranı"dır, "başarı" denmez. Zayıf bir model işi yapmadan "bitti" diyebilir.

### 7. Yerel modelin hatalarından ders çıkarması

**Fable kararı, en küçük hali.**

- Bir `ollama:` halkası başlarken aynı `project_key` ve aynı `link` için son 3 farklı döngü nedeni istemin başına "Bu projede bilinen tuzaklar" bloğu olarak eklenir. Her neden, kaydedilen araç adı ile girdi ya da hata özetidir. Bu bilgi `routing_outcomes.loop_detail` alanında saklanır.
- Aynı `root_run_id` satırları dışlanır (Fable kararı); yoksa ikinci yerel deneme aynı döngüyü hem notta hem blokta iki kez alır.
- Bloğun toplam uzunluğu en fazla 500 karakterdir ve içerik veri olarak tırnak içinde geçer.
- Blok bulut halkalarına eklenmez.

### 8. API ve izinler

**Fable kararı.**

- `GET /api/models/routing` ve `PUT /api/models/routing`: kural tablosu, zincirler, eşikler ve `local_model`. Mevcut `models` satırı `ayar:yaz` iznini ister, yeni izin türü eklenmez. Fiilen yalnız Yönetici düzenler.
- `GET /api/routing/outcomes`: halka başına özet (koşu sayısı, tamamlama oranı, döngü oranı, ortalama süre). Yetki tablosuna `veri:oku` ile tek bir satır eklenir, böylece diğer roller salt okur. Sonuç `scopeFor` ile süzülür.
- `PUT` doğrulaması:
  - Halkalar bilinen önekle (`ollama`, `claude`, `codex`, `cursor`) başlar.
  - Zincir boş değildir.
  - Eşikler pozitif tam sayıdır.
  - `max_handoffs` 1 ile 10 arasındadır.
- OpenAPI ve `ccam` CLI aynalanır (`ccam routing`, `ccam routing outcomes`). Proje kuralı gereği belgeler ve i18n birlikte güncellenir.

### 9. Arayüz

Modeller sayfasına "Yönlendirme" sekmesi eklenir:

```
Yerel model: [qwen3 v]   Varsayılan zincir: ollama:@local > ollama:@local > claude:sonnet
(! Yerel model tanımlı değil ya da çekili değil: otomatik koşular doğrudan buluta gider)
Kurallar (ilk eşleşen kazanır)
  # | Proje            | Koşu türü  | Zincir                          |
  1 | ai-cockpit       | flow_step  | ollama:@local > claude:sonnet   | [sil]
  [+ kural]
Döngü eşikleri: tekrar 3/10  hata 3  boşta 15 dk / 200000 token   En fazla devir: 3
Yerel model sonuçları
  Halka          Koşu  Tamamlama  Döngü  Ort. süre
  ollama:qwen3     42     61%      24%    3 dk
  claude:sonnet    17     88%       6%    5 dk
```

- Run Agent model seçicisine "Otomatik (yönlendirme)" seçeneği eklenir.
- Koşu ekranında devretme olunca bir satır görünür: "qwen3 döngüye girdi (tekrar), claude:sonnet ile devam ediyor".
- Uyarı kural düzenleyicisinde `loop` türü seçilebilir.

Yeni metinler bütün dillerde eklenir (i18n-parity).

## Kısıtlar

- Hook alımı ve koşu akışı engellenmez ve yavaşlamaz. Bekçi zarf başına sabit iş yapar: kayan pencere ve sayaç.
- Bütün yeni kaynak dosyaları proje kuralındaki başlık yorumunu taşır.
- Şema değişikliği yalnız `CREATE TABLE IF NOT EXISTS` ile yapılır.
- WebSocket'te mevcut mesaj türleri değişmez, yalnız `run_handoff` eklenir.
- Gerçek dashboard token'ı, gizli değerler ve iç proje adları kod, test ve belgelere girmez.
- Testler gerçek `~/.claude/settings.json` dosyasına dokunmaz (`DASHBOARD_SKIP_HOOK_INSTALL=1`).

## Riskler

- **Yarım kalan çalışma ağacı.** `killRun` bir dosyanın yazımını yarıda kesebilir ve sonraki halka bozuk dosyayı devralır. Geri alma yoktur. Nottaki `git status` çıktısı yalnız durumu görünür kılar.
- **Ollama'da token verisi.** Ollama koşularında token alanları sıfır gelebilir. O zaman `idle` ölçütü o koşuda çalışmaz; diğer iki ölçüt çalışır.
- **Codex ve Cursor zarf biçimi.** Bu biçimler uygulamada doğrulanacak. Çevrilemezse o sağlayıcıda bekçi kapalı kalır. Bu bir eksiklik olarak kabul edilir, hata sayılmaz.

## Uygulayıcıya kalanlar

- Bekçinin `run-spawner` içinde tam olarak bağlanacağı nokta ve kayan pencerenin veri yapısı.
- Codex ve Cursor zarflarının çevrimi.
- Arayüz bileşenlerinin yerleşimi. Mevcut Modeller sayfasının bileşenleri kullanılır.
- `inputKey` hash yöntemi: stdlib `crypto`, kararlı anahtar sırası.
