# Headroom kokpitte: token tasarrufunun tamamı kokpitin içinde

Durum: taslak, onay bekliyor (9 Aralık 2026)
Kaynaklar: [headroom-desktop](https://github.com/gglucass/headroom-desktop) (MIT, Garm Tech BV) ve sıkıştırma motoru `headroom-ai` ([headroomlabs-ai/headroom](https://github.com/headroomlabs-ai/headroom), Apache-2.0).

## Neden

Bugün token tasarrufu ayrı bir masaüstü uygulamasıyla sağlanıyor: Headroom.app (`/Applications/AI/Headroom.app`). Uygulama 6767'de bir ara vekil açıyor, istekleri 6768'deki Python motoruna iletiyor; motor istemleri sıkıştırıp API'ye gönderiyor. Uygulama hesap ve ücretli abonelik istiyor; panosu, öğrenimleri, eklenti ekranı ve durum satırı var.

Kullanıcının isteği iki cümle:
- "Headroom'un sağladığı tüm avantajlar ai-cockpit içerisinde sunulsun."
- "Bizim akış süreçlerimize otomatik eklensin."

Yani kokpit, Headroom.app'in kullanıcıya sağladığı her faydayı kendisi sunar; Headroom.app ve abonelik gereksiz kalır. Kokpitin başlattığı her ajan çalıştırması ve akış adımı, kimse bir şey açıp kapatmadan sıkıştırmadan geçer.

## Headroom'un avantajları ve kokpitteki karşılıkları

| Headroom avantajı | Kokpitte |
|---|---|
| Sıkıştırma vekili (istem, araç çıktısı, log sıkıştırma; CCR ile geri alma; önbellek dostu mod) | Kokpit motoru çalıştırır ve izler (Hedef 1) |
| Claude Code, Codex, OpenCode, Grok yönlendirmesi | Kokpit çalıştırmaları otomatik (Hedef 2); etkileşimli oturumlar için genel yönlendirme anahtarı (Hedef 3) |
| Tasarruf panosu (günlük/aylık, ajan başına, maliyet kırılımı) | Analitik > Tasarruf (Hedef 4) |
| Etkinlik akışı (istek başına sıkıştırma ayrıntısı) | Tasarruf sayfasında son istekler (Hedef 4) |
| Proje öğrenimleri (`headroom learn`) | Öneriler sayfası, akış sonrası otomatik (Hedef 6) |
| Eklentiler (rtk, markitdown, serena, codebase-memory, context7, ponytail, caveman, chisle) | Eklenti ekranı: durum ve onaylı kurulum (Hedef 7) |
| Çıktı tasarrufu (terse eklentilerin ölçümü) | `headroom output-savings` sonucu Tasarruf sayfasında (Hedef 4) |
| Okuma denetimi (`headroom audit-reads`) | Mevcut "tekrar okunan dosyalar" raporunun yanına (Hedef 8) |
| Claude durum satırında tasarruf | Kokpitin kendi `statusline/` betiğine tasarruf alanı (Hedef 9) |
| Kaldırma: tüm yönlendirmeleri geri alma | Genel yönlendirme kapatılınca yedekten geri yükleme (Hedef 3) |
| MCP `headroom_compress` / `headroom_retrieve` | Durumu gösterilir (Hedef 7) |

## Hedefler

1. **Vekil yönetimi.** Kokpit `headroom proxy` sürecini başlatır, durdurur, çökünce yeniden başlatır, sağlığını (`GET /stats`) izler. Motor mevcut kurulumdan çalışır; yeni bir şey indirilmez.
2. **Akışlara ve kokpit çalıştırmalarına otomatik bağlanma.** Vekil sağlıklıysa kokpitin başlattığı ajanlar ona yönlendirilir, çalıştırma başına ortam değişkeniyle:
   - Claude Code (Ajan Çalıştır, akış `agent` adımı, inceleyici): `ANTHROPIC_BASE_URL`.
   - Codex (Codex çalıştırma, akış adımı): vekilin OpenAI ucu.
   - Vekil sağlıksızsa yönlendirme verilmez, çalıştırma doğrudan API'ye gider, olay kaydına "sıkıştırmasız çalıştı" düşer. Vekil yüzünden hiçbir çalıştırma başarısız olmaz.
3. **Genel yönlendirme (kokpit dışındaki oturumlar).** Ayarlarda tek anahtar: açılınca kokpit, Headroom.app'in yaptığı gibi `~/.claude/settings.json` `env.ANTHROPIC_BASE_URL`, `~/.codex/config.toml` sağlayıcı bloğu ve OpenCode yapılandırmasını vekile yönlendirir. Her düzenlemeden önce zaman damgalı yedek; bloklar `# >>> ai-cockpit:headroom >>>` işaretleriyle çitlenir. Kapatınca ya da vekil kalıcı olarak düşünce (sağlık denetimi art arda başarısız) yönlendirme geri alınır, istemciler doğrudan API'ye döner. Mevcut `cc-mutate` ve `codex-config-mutate` kullanılır.
4. **Tasarruf sayfası (Analitik > Tasarruf).** `/stats` verisinden: kazanılan dolar ve token (ölçülen ve öngörülen ayrı), günlük ve aylık grafik, sıkıştırma oranı, maliyet kırılımı (önbellek, sıkıştırma, araç arama), ajan ve proje dağılımı, son istekler listesi, çıktı tasarrufu tahmini. Kokpitin kendi maliyet kayıtlarıyla yan yana.
5. **Akış koşusu başına tasarruf.** Akış koşusu ve görev satırında maliyetin yanında "sıkıştırmayla kazanılan" (koşu başı ve sonu `/stats` farkı).
6. **Öğrenimler.** Akış koşusu bitince o deponun oturumları için `headroom learn` kuru çalışır; öneriler Öneriler sayfasına (D5 öneri motoru) düşer, onaylanınca `--apply` ile yazılır. Öneriler sayfasından elle "tüm projeleri tara" (`--all`) da tetiklenir.
7. **Eklentiler.** Her eklenti için: kurulu mu, sürüm, etkin mi. Kurulu değilse "Kur" düğmesi: kurulacak şeyi, kaynağını ve boyutunu gösterir, kullanıcı onaylamadan hiçbir şey indirmez ve kurmaz. MCP sıkıştırma araçlarının ve rtk hook'unun durumu da burada.
8. **Okuma denetimi.** `headroom audit-reads` sonucu, kokpitin mevcut tekrar okuma raporunun (`rereads.js`) yanında ikinci görüş olarak.
9. **Durum satırı.** Kokpitin `statusline/` betiği, vekil çalışıyorsa bugünkü tasarrufu gösterir.
10. **Headroom.app ile birlikte yaşama.** Headroom.app 6767'yi tutuyorsa kokpit vekil başlatmaz ve genel yönlendirmeye dokunmaz; mevcut vekili okur ve kendi çalıştırmalarını ona yönlendirir. Uygulama kapanınca kokpit devralır. Kullanıcı Headroom.app'i istediği an kaldırabilir.

## Hedef olmayanlar

- Sıkıştırmayı Node ile yeniden yazmak. Motor Python'da kalır.
- Hesap, abonelik, giriş, referans, deneme bildirimleri, Sentry ve analitik telemetri, otomatik güncelleme, Windows ve Linux.
- Headroom bellek özellikleri. Headroom.app de onları kapalı çalıştırıyor (`--no-memory-tools --no-memory-context`).
- Motorun kendisini kurmak ya da güncellemek. Motor yoksa ekran nasıl kurulacağını söyler; kurulum kullanıcının onayıyla.
- opencode üzerinden GLM (`zai-coding-plan`): motor bu sağlayıcıyı tanımıyor; GLM adımları doğrudan gider.
- Yerel Ollama çalıştırmaları (`local-claude.js`): kendi `ANTHROPIC_BASE_URL`'lerini veriyorlar, dokunulmaz.
- 8787'deki eski ikinci vekil (headroom 0.27): yalnız raporlanır, durdurulmaz.

## Kaçınılacaklar (başarısızlık sayılır)

- Vekil düştüğü için bir ajan çalıştırmasının, akışın ya da kullanıcının kendi Claude Code oturumunun bozulması.
- Genel ayarların yedeksiz ya da çitsiz değiştirilmesi, kapatınca eski hale dönmemesi.
- Onaysız indirme, kurulum ya da `learn --apply` yazımı.
- İstem içeriğinin ya da vekil loglarının kokpit veritabanına kopyalanması. Kokpit yalnız `/stats` sayılarını ve istek başına özet sayıları saklar.
- Headroom.app çalışırken 6767'yi ele geçirmeye çalışıp iki vekili çakıştırmak.

## Kısıtlar

- Motor: `~/Library/Application Support/Headroom/headroom/runtime/venv/bin/python3 -P -m headroom.cli` (headroom-ai 0.45.0). Yol ayarlanabilir (`HEADROOM_PYTHON`); bulunamazsa özellik "motor yok" der ve kapalı kalır.
- Port: 6767. Kokpit vekili doğrudan 6767'ye bağlar; ara Rust vekili yok.
- Motor bayrakları Headroom.app ile aynı başlar: `--no-http2 --no-rate-limit --learn --no-memory-tools --no-memory-context`. `--log-messages` açılmaz (istem içeriği diske yazılmasın); etkinlik akışı bunsuz elde edilebilen sayılarla sınırlıdır.
- `headroom learn` analiz için bir LLM çağırır, maliyeti vardır: otomatik tetikleme akış koşusu başına en çok bir kez, ayarla kapatılabilir.
- Lisans: kod kopyalanmaz. Kopyalanırsa MIT telif satırı ve Apache-2.0 NOTICE korunur.
- ai-cockpit kuralları: arayüz Türkçe, i18n eşliği, `npm run verify`, hook'lar engellemez.

## Yaklaşımlar

| Yol | Ne | Artı | Eksi |
|---|---|---|---|
| **A. Kokpit motoru yönetir (seçilen)** | Kokpit vekil sürecini, yönlendirmeyi, panoyu, öğrenimleri ve eklentileri üstlenir. | Tüm avantajlar kokpitte; Headroom.app ve abonelik gereksiz; sıkıştırma kalitesi aynı; akışlara doğal bağlanır. | Süreç yönetimi, genel ayar düzenleme ve sağlık izleme yazılmalı; motor güncellemesi elle. |
| B. Yalnız gösterge | Headroom.app'in `/stats`'ını okuyup göster. | Küçük. | Ücretli uygulama kalır; "tüm avantajlar kokpitte" isteğini karşılamaz. |
| C. Node ile yeniden yaz | Sıkıştırmayı kokpitte uygula. | Python bağımlılığı biter. | Aylar sürer, kalite düşer. Elendi. |

Kullanıcı nasıl yapılacağını bize bıraktı; A seçildi.

## Tasarım

### Sunucu: `server/lib/headroom.js`

- `status()`: 6767'de kim var (yok / kokpitin vekili / başka süreç, ör. Headroom.app), `/stats` cevap veriyor mu, motor yolu ve sürümü, 8787'de ikinci vekil var mı, genel yönlendirme açık mı.
- `start()`, `stop()`: kokpitin kendi vekili, kendi launchd ajanıyla (`~/Library/LaunchAgents/net.ai-cockpit.headroom.plist`, `KeepAlive` açık, `ThrottleInterval` ile çökme döngüsü sınırlı). Vekil kokpitten bağımsız yaşar; kokpit kapalıyken çökse de launchd yeniden başlatır. `start` ajanı yükler, `stop` boşaltır. Ajan dosyası ilk kez yazılırken ekran neyi kuracağını gösterir ve onay ister; kaldırma ajanı ve dosyayı siler.
- `routeEnv(agent)`: kısa süreli sağlık önbelleği iyiyse ilgili ortam değişkenlerini, değilse `{}` döner. `run-spawner`, `codex-run-spawner`, `flows/agents.js` ve `reviewer.js` çalıştırma ortamını kurarken ekler.
- `globalRouting.enable()/disable()`: Hedef 3; yedek, çit, geri alma.
- `snapshot()`: `/stats` sayıları; periyodik kayıt, koşu farkı.
- `addons`: algılama ve onaylı kurulum komutları (her eklentinin kendi resmi kurulum yolu).
- Ayarlar: `headroom.enabled` (varsayılan açık), `headroom.autoStart`, `headroom.learnModel`, `headroom.globalRouting` (varsayılan kapalı), `headroom.learnAfterFlow`, `HEADROOM_PYTHON`.

### Rotalar ve CLI

- `GET /api/headroom/status`, `POST /api/headroom/start|stop`, `POST /api/headroom/routing` (aç/kapat), `GET /api/headroom/savings?range=`, `GET /api/headroom/activity`, `POST /api/headroom/learn`, `GET /api/headroom/addons`, `POST /api/headroom/addons/:id/install` (onay belirteci ister), `GET /api/headroom/audit-reads`.
- `ccam headroom status|start|stop|routing|savings|learn|addons` (CLI kuralı: global seçenek adları yeniden kullanılmaz).
- MCP: aynı işlemler kokpit MCP araçları olarak.

### Arayüz

- **Ayarlar > Token sıkıştırma:** durum rozeti (kokpitte çalışıyor, Headroom.app'te çalışıyor, kapalı, motor yok), başlat ve durdur, genel yönlendirme anahtarı (neyi değiştireceğini listeler), ayar anahtarları, ikinci vekil uyarısı.
- **Ayarlar > Eklentiler:** liste, durum, onaylı kurulum.
- **Analitik > Tasarruf:** Hedef 4 ve 8.
- **Akış koşusu ve görev satırı:** maliyetin yanında kazanç.
- **Öneriler:** headroom-learn önerileri, mevcut onay akışıyla.

## Teslim sırası (önerilen)

1. Motor yönetimi + `status` + Ayarlar rozeti.
2. Kokpit çalıştırmalarına ve akışlara otomatik yönlendirme + koşu başına kazanç.
3. Tasarruf sayfası (pano, etkinlik, çıktı tasarrufu, okuma denetimi) + durum satırı.
4. Öğrenimler → Öneriler.
5. Genel yönlendirme anahtarı.
6. Eklentiler ekranı.

Her adım ayrı commit, kendi testleriyle; 2. adım bitince Headroom.app kapatılıp kokpit tek başına denenir.

## Tasarımcının kararları (inceleyici sorularından, kullanıcı düzeltebilir)

- **Koşu ortasında vekil düşerse:** sağlık yalnız başlangıçta denetlenir; koşu sırasında düşerse adım hata verir ve olay kaydı "vekil koşu sırasında düştü" der. Otomatik yeniden deneme yok; akışlardaki mevcut "yeniden dene" düğmesi kullanılır ve o denemede vekil sağlıksızsa doğrudan gider. Hedef 2'deki "bozulmaz" sözü başlangıç için geçerlidir.
- **Koşu başına kazanç kesinliği:** koşunun worktree yolu `savings.per_project` anahtarıyla eşleşiyorsa o sayı kullanılır (kesin). Eşleşmezse `/stats` farkı "yaklaşık" etiketiyle gösterilir; aynı anda başka koşu varsa sayı gösterilmez.
- **Öğrenim hedefi:** `--apply` varsayılanı Headroom.app ile aynı: `CLAUDE.local.md` (kişisel, git dışı). Proje yolu worktree değil ana depo.
- **Headroom.app'in kendi yönlendirmesi:** `~/.claude/settings.json` içindeki 6767 adresi kokpitin vekiliyle de aynen çalışır; kokpit o girdiye dokunmaz, kendi çitli bloğunu yalnız girdi yoksa ekler. Headroom.app 6767'yi yeniden alırsa kokpit geri çekilir (Hedef 10); yarış yok, kokpit portu yalnız boşken alır.
- **Vekil kendi launchd ajanıyla ayakta tutulur** (kullanıcı kararı, 9 Aralık 2026): kokpit kapalıyken de vekil çökerse yeniden başlar, genel yönlendirme ölü porta bakmaz.
- **Öğrenim modeli:** Headroom.app ile aynı, `--model` verilmez (motor API anahtarından seçer). Ayarlarda `headroom.learnModel` ile değiştirilebilir (ör. yerel Ollama modeli). Model bulunamazsa öğrenim atlanır ve Öneriler'de "öğrenim çalışmadı: model yok" görünür; akış etkilenmez.
- **Varsayılan açık:** kokpit çalıştırmalarının yönlendirilmesi varsayılan açık (kullanıcı: "akışlarımıza otomatik eklensin"). Genel yönlendirme varsayılan kapalı.

## Kurucuya kalanlar

- Codex'in vekile çalıştırma başına nasıl yönlendirileceği (`-c` sağlayıcı geçersiz kılma ya da `OPENAI_BASE_URL`) ve abonelik girişli Codex'te çalışıp çalışmadığı; çalışmıyorsa Codex o adımda kapsam dışı bırakılır ve not edilir.
- Sağlık önbelleği süresi, launchd `ThrottleInterval` değeri, genel yönlendirmeyi geri almadan önceki başarısız denetim sayısı.
- `/stats` alanlarının tam eşlemesi ve etkinlik akışının hangi uçtan geldiği.
- Testler: `routeEnv` (sağlıklı/sağlıksız/yerel), port sahibi tespiti, yedek ve geri alma, koşu farkı, öneri dönüşümü, onaysız kurulumun reddi.
