# D2-D5 açık maddeler: Fable kararları

Tarih: 2026-12-06. Karar veren: Fable (kullanıcı vekili). Dayanak: `docs/superpowers/specs/2026-11-04-dagitik-vibe-coding-design.md` ilkeleri (abonelik belirteci aracından çıkmaz; "yalnız yerel" repo buluta gitmez; insan kapısı varsayılan; hiçbir şey kendiliğinden uygulanmaz; en küçük değişiklik; yeni bağımlılık yok). Her satır: madde, karar, kısa neden.

## D2 Modeller ve hesaplar

| # | Madde | Karar | Neden | Karar veren |
|---|---|---|---|---|
| D2-1 | ccr istek kaydı tablo ve sütun adları doğrulanamadı | Plandaki gibi: eşleme tablosu + `unknown-schema` yedeği; ilk gerçek kayıttan sonra eşleme düzeltilir | Tahmin edilen ad yanlışsa ekran boş kalır, veri sızmaz | Fable (kullanıcı vekili) |
| D2-2 | LM Studio bellek kullanımı | Yalnız yüklü / yüklü değil; bellek çubuğu yalnız Ollama'da | 9 Ara: `state` alanı LM Studio belgesinde doğrulandı (`loaded` / `not-loaded`, /api/v0/models); canlı sunucuyla denenmedi | Fable (kullanıcı vekili) |
| D2-3 | Claude Code'un oturum başına ccr'den geçmesi (D2b) | Şimdi yok. ccr profil biçimi doğrulanınca ayrı iş olarak açılır; `run-spawner.js` değişmez | Doğrulanmamış biçimle çalıştırıcı değiştirmek risk; kapsam büyür | Fable (kullanıcı vekili) |
| D2-4 | Etiketsiz repoda zorlama | `enforceUnlabeled` varsayılan kapalı; arayüz etiketsiz repoyu açıkça "etiketsiz" gösterir; etiket konan repoda kural her zaman serttir | Tek kullanıcı kurulumunda her repo bir anda Claude/Codex'i kaybetmesin; etiket konunca spec kuralı aynen geçerli | Fable (kullanıcı vekili) |
| D2-5 | ccr `credentials` ve `Router.default` biçimi | Doğrulandı (context7, 6 Aralık 2026): `Router.default` alanı 3.x'te yok (`builtInRules`, `fallback`, `rules` var); `credentials` var ama anahtar değeri ister. Kokpit `Router` ve `credentials` yazmaz; havuz işareti yalnız kayıtta durur | Var olmayan alan yazılmaz; anahtar değeri yazılmaz (D2-7) | Fable (kullanıcı vekili) |
| D2-6 | `config.sqlite` varken içe aktarma, ccr yönetim API'sine yazma | Yok. Kokpit yalnız önizleme verir, kullanıcı ccr arayüzünden elle uygular | Doğrulanmamış API'ye yazma; canlı SQLite'a dokunulmaz | Fable (kullanıcı vekili) |
| D2-7 | Anahtarın config'e düz yazılması | Yazılmaz. Kokpit anahtar değerini hiç okumaz; config'e yalnız ortam değişkeni başvurusu (`$AD`) koyar, önizlemede de ad görünür. ccr 3.x'in bu başvuruyu çözdüğü doğrulanmadı; arayüz "çözmezse anahtarı ccr arayüzünden girin" der | Anahtar değeri kokpitten hiç geçmezse sızamaz; inceleme notunun eğilimi de bu | Fable (kullanıcı vekili) |
| D2-8 | Plan yazılırken oluşan `~/.claude-code-router/config.sqlite` ve `app-data/` | Dokunulmaz; silme kararı kullanıcıda | Geri alınamaz işlem kullanıcıya sorulur | Fable (kullanıcı vekili) |
| D2-9 | Ollama `:cloud` / `-cloud` etiketleri | Bulut sayılır: yerel model listesinde "bulut" rozetiyle görünür, yerel rota ve yerel inceleyici olamaz, ccr config'inde "yalnız yerel" etikette atlanır | Model uzak sunucuda çalışır; "yalnız yerel" kuralını delmesin | Fable (kullanıcı vekili) |
| D2-10 | Canlı kontrol adımı (`bin/ai-cockpit restart`) | Yapılmaz; kullanıcının çalışan kokpiti yeniden başlatılmaz. Doğrulama testler ve geçici sunucuyla | Kullanıcının çalışan servisine dokunma kuralı | Fable (kullanıcı vekili) |

## D3 Görev maliyeti

| # | Madde | Karar | Neden | Karar veren |
|---|---|---|---|---|
| D3-1 | Zayıf bağlarla (saat, plan dosyası) maliyet yazımı | Yok; yalnız dal adı ve görev worktree'si | Yanlış göreve maliyet yazmak, bilinmemesinden kötü | Fable (kullanıcı vekili) |
| D3-2 | Tamamlama | Kullanıcının düğmesi; önizleme, onay, sonra yazım. Commit yalnız plan dosyası, push yok | Hiçbir şey kendiliğinden uygulanmaz | Fable (kullanıcı vekili) |
| D3-3 | Canlı duman testi (`restart`) | Yapılmaz (D2-10 ile aynı) | Aynı | Fable (kullanıcı vekili) |

## D4 Gözden geçiren ajan

| # | Madde | Karar | Neden | Karar veren |
|---|---|---|---|---|
| D4-1 | `--setting-sources ""` kararlılığı | Bayrak kullanılır; tek kullanımlık worktree ve kirli-ağaç denetimi kalır | Bayrak bozulsa da inceleme yazarsa geçersiz sayılır | Fable (kullanıcı vekili) |
| D4-2 | Codex `-s read-only` ağ erişimi doğrulanmadı | Kabul; Codex yalnız "bulut serbest" repoda seçilebilir | 9 Ara: codex-cli 0.164.0 `codex sandbox -c sandbox_mode="read-only"` ile denendi: DNS/ağ kapalı, dosya yazma reddedildi (sandbox dışı kontrol 200) | Fable (kullanıcı vekili) |
| D4-3 | Makinede yerel Qwen yok | Kokpit indirmez; "yalnız yerel" repoda inceleme anlaşılır 502 verir, `ollama pull` kullanıcıda | Yazılım kurma ve model indirme kullanıcı kararı | Fable (kullanıcı vekili) |
| D4-4 | Hassas dosya listesi | Sabit varsayılan liste; repo başına düzenleme sonra | En küçük değişiklik; otomatik birleştirme zaten çalışmıyor | Fable (kullanıcı vekili) |
| D4-5 | Yerel birleştirmede inceleme zorunlu mu | İsteğe bağlı: inceleme kaydı yoksa eski davranış; kayıt varsa insan onayı olmadan birleşmez | Geriye uyum; insan kapısı inceleme yapılınca devreye girer | Fable (kullanıcı vekili) |
| D4-6 | Otomatik birleştirmeyi çalıştıran kod | Merkezi (M4) bekler. D4 yalnız işareti okur ve uygunluğu hesaplar, gösterir | Denetim kaydı ve lider özeti merkezde; denetimsiz otomatik birleştirme olmaz | Fable (kullanıcı vekili) |
| D4-7 | Gerçek PR'a yorum | Yalnız kullanıcı önizlemeyi görüp onaylayınca; geliştirme sırasında gerçek yorum yazılmadı | Dışarıya yazan işlem kullanıcı onayı ister | Fable (kullanıcı vekili) |

## D5 Öneri motoru

| # | Madde | Karar | Neden | Karar veren |
|---|---|---|---|---|
| D5-1 | `MODEL_LADDER` ve model bilinmediğinde genel kart | `haiku < sonnet < opus`; model bilinmiyorsa genel "daha güçlü model dene" kartı, en üstteyse kart yok | Kaba ama yanlış yönlendirmez; öneri uygulanmaz | Fable (kullanıcı vekili) |
| D5-2 | Yoksayma kalıcılığı | Sunucu tarafı (`~/.ai-cockpit/suggestions.json`), imza değişince kart yeniden çıkar | İki tarayıcıda aynı durum; inceleme notunun eğilimi | Fable (kullanıcı vekili) |
| D5-3 | Yerleşim | Topluluk sayfasında en çok 3 kartlık şerit + ayrı "Öneriler" sayfası; kenar çubuğunda sayı rozeti yok | Spec iki yeri de sayar; rozet ek iş, sonra | Fable (kullanıcı vekili) |
| D5-4 | Kural 4 kime | Yalnız görev sahibine | Spec "görev sahibine" der | Fable (kullanıcı vekili) |
| D5-5 | Kural 4 sayımı | Sahip + bulgu türü, zaman penceresiz | Veri azken pencere kartı hiç çıkarmaz | Fable (kullanıcı vekili) |
| D5-6 | "Tek dosya" yorumu | Tek ve glob içermeyen `Alan`; `est` ya da alan yoksa küçük sayılmaz | Bilinmeyen küçük sayılmaz | Fable (kullanıcı vekili) |
| D5-7 | Lidere bildirim | Merkezi (M2) bekler; şimdilik kartta not ve yerel bildirim | Merkez yok | Fable (kullanıcı vekili) |
| D5-8 | `used_percent` ölçeği | 0-100 (koddan doğrulandı: `usage-limits.js` `normWindow`, `claudeUsageToLimits`) | Eşikler bu ölçekte | Fable (kullanıcı vekili) |
| D5-9 | i18n yeri ve taslak dosya yolu | Anahtarlar mevcut `cockpit.json` içinde `suggestions.*`; sunucu `titleKey` olarak `suggestions.<kural>` döner. Taslak diğerleri gibi `docs/superpowers/specs/` altında | Yeni ad alanı altı dilde kayıt ister; depoda `design/` klasörü yok | Fable (kullanıcı vekili) |

## Taslak onayları

Planlardaki "kullanıcıya sun, onay al" adımlarını kullanıcı Fable'a devretti. Onaylar taslak hazırlandıkça buraya yazılır.

| Taslak | Karar | Not | Karar veren |
|---|---|---|---|
| `specs/2026-12-06-d2-modeller-taslak.html` | Onaylandı (6 Aralık 2026) | Kapsam değişmiyor. Taslaktaki "Havuza ekle" düğmesi uygulamada anahtar (switch) olur | Fable (kullanıcı vekili) |
| `specs/2026-12-06-d3-maliyet-taslak.html` | Onaylandı (6 Aralık 2026) | Kapsam değişmiyor | Fable (kullanıcı vekili) |
| `specs/2026-12-06-d4-inceleme-taslak.html` | Onaylandı, bir düzeltmeyle (6 Aralık 2026) | "Yalnız yerel" repoda bulut inceleyici seçenekleri soluk değil, hiç gösterilmez (plan kuralı) | Fable (kullanıcı vekili) |
| `specs/2026-12-06-d5-oneriler-taslak.html` | Onaylandı, bir düzeltmeyle (6 Aralık 2026) | Kural 5 metni tahtanın kalp atışı eşiğini (varsayılan 4 saat) söyler, "on gündür" değil | Fable (kullanıcı vekili) |

Taslaklar tarayıcıda açılarak değil, içerikleri okunarak onaylandı.

## Uygulama sırasında alınan kararlar (Fable, kullanıcı vekili)

- Ajan Çalıştır sayfası: yalnız yerel etiketli klasörde sağlayıcı seçici kapatılmadı. Uyarı şeridi gösterilir, bulut isteğini sunucu 403 ile reddeder. Neden: seçiciyi kapatmak sayfayı çıkmaza sokuyordu.
- D4 i18n: var olan `community.review` metni korunup yeni grup `community.reviewer.*` adını aldı.
- D5 kural 4: tekrarlayan bulgu kartı yalnız kokpit sahibinin kendi görevlerinden üretilir (sunucuda süzülür), başkasının bulguları bu makinede kart olmaz.
- D5: görev başına model bilgisi yok (maliyet modülü model başına maliyet verir). Kural 1 kartı model adı olmadan "bir üst model deneyin" der.
- D5: Öneriler sayfası zamanlayıcıyla yenilenmez; her açılışta bir kez okur (her okuma tahtayı sağlayıcıdan çeker).
- D5: sahipsiz görev bildirimi gönderilemese de o durum için yeniden denenmez (bildirim yağmuru olmasın diye).

## Güvenlik sıkılaştırmaları (gözden geçirme bulguları, hepsi testli)

- `local-models.js`: yerel adres istekleri yönlendirmeyi izlemez (`redirect: "error"`).
- `plan-write.js`: plan yolu dosyası yalnız yokken yazılır; defter dosyasında sembolik bağ izlenmez (`UNSAFE_PATH`).
- `reviewer.js`: diff taraması hunk içindeki `+++` satırlarını da okur; inceleyici çıktısı tek bir JSON nesnesi olmak zorundadır.
- `reviewer.js`: inceleyici süreci yalnız izinli ortam değişkenlerini alır; çıktıda gizli anahtara benzeyen metin gizlenir ve sonuç Engel olur.
- `mcp/permission.js`: iptal edilen soru 401/404 dönünce beklemeyi bırakır (askıda kalan süreç).

## D2b (2026-12-09, kullanıcı: "d2b planına başla")

D2-3 kapandı, ccr'siz: Ollama 0.40+ Anthropic Messages API'sini kendisi sunuyor (`/v1/messages` doğrulandı). Claude Code `ANTHROPIC_BASE_URL=<ollama>` ve `ANTHROPIC_AUTH_TOKEN=ollama` ile yerel modelde çalışıyor; ccr profili (`ccr default-claude-code cli`) sağlayıcı ayarı gerektirdiği için kullanılmadı.

- Model kimliği `ollama:<ad>` olan Claude çalıştırması yereldir (`server/lib/local-claude.js`). Sunucu adı Ollama'nın yerel listesinde arar; bulut etiketi ya da çekilmemiş model 400 `ELOCALMODEL`.
- Yerel çalıştırma `~/.ai-cockpit/local-claude` yapılandırma dizinini kullanır: kullanıcının eklentileri, MCP sunucuları ve kancaları (bulut çağırabilirler) girmez, istem yerel modele sığar. `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
- "Yalnız yerel" etiketli repoda yerel model çalıştırması serbest; bulut ajanları kapalı kalır.
- Run sayfasının Claude model listesine yerel Ollama modelleri eklenir.
- Sınır: yerel oturumlar ayrı yapılandırma dizininde durur, `~/.claude/projects` altındaki oturum keşfi onları görmez; çalıştırma kendi akışıyla izlenir. LM Studio Anthropic API'si doğrulanmadı, yalnız Ollama.
