# Kullanıcı yönetimi, Google girişi ve proje bazlı erişim

Tarih: 2026-12-16. Durum: taslak, kullanıcı onayı bekliyor.

## Amaç ve neden

Kullanıcının sözü: "Bunun kullanıcı yönetimi de olmalı ki herkes kendi işini takip edebilsin merkezi bir yerden."

Bugün kokpit tek kişilik. Varsayılan olarak 127.0.0.1'de çalışır, LAN'a açılırsa tek ortak `DASHBOARD_TOKEN` ile korunur. Veri üç yoldan gelir: yerel hook'lar, uzaktaki `ai-cockpit-agent` (4821 portu, ortak hook token'ı) ve SSH ile çekme (`remote_sources`). Hiçbir kayıtta "bu kimin" ya da "hangi proje" bilgisi tutarlı biçimde yok.

İstenen şunlar:

- Merkezde tek bir kokpit olacak.
- Bazı kişiler kendi makinesinde ajan çalıştırıp merkeze veri yollayacak. Bazıları ortak kokpitte iş başlatacak. İki model birlikte çalışacak.
- Herkes kendi işini (oturumlar, koşular, iş tahtası görevleri, maliyet) tek yerden görebilecek.
- Giriş, şirketin Google hesaplarıyla yapılacak.
- Yetkiler rol tabanlı (RBAC) olacak.
- Yönetici, bir kullanıcının hangi projeleri görüp hangilerini göremeyeceğini tanımlayabilecek. Bu proje bazlı erişim ilk sürümde gelecek.
- Projeler şirketin GitLab sunucusuna (`git.profelis.com.tr`) taşınacak. GitHub da desteklenmeye devam edecek.

## Hedefler

1. Google OIDC ile giriş. Yalnız `profelis.com.tr` alan adındaki hesaplar kabul edilir.
2. Dört sabit rol (yönetici, ekip lideri, üye, izleyici) ve her API ucunu bir izinle eşleyen tablo. Tabloda karşılığı olmayan uç reddedilir.
3. Her iş kaydında `owner_user_id` ve `project_key` alanları.
4. Kişiye özel ajan token'ları. Bir token'la gelen veri o kişiye yazılır.
5. Proje bazlı erişim. Yönetici kullanıcıya proje açar ya da kapatır. Süzgeç API'ye, WebSocket'e ve dışa aktarmaya uygulanır.
6. Panelde "Benim işlerim / Herkes" filtresi. Varsayılan "Benim işlerim".
7. Hiç kullanıcı tanımlanmamış kurulumda bugünkü davranış hiç değişmez.

## Hedef dışı (bu faz)

- Model yönlendirme ve ajan döngü algılama. Ayrı spec ve ayrı faz olarak, bu işten sonra yapılacak.
- Arayüzden özel rol ya da izin tanımlama. Roller kodda sabit.
- Şifreyle giriş, GitHub/GitLab ile giriş, Google dışında SSO.
- Federasyon (her kişinin ayrı kokpiti ve bir toplayıcı merkez).
- Ekip, grup ya da organizasyon hiyerarşisi.

## Kabul edilmeyecek sonuçlar

Teknik olarak çalışsa bile şunlar başarısızlık sayılır:

- Erişimi olmayan bir projenin transcript'i, olayı, maliyeti ya da koşusu herhangi bir yoldan görünürse: liste, detay, analiz, dışa aktarma, WebSocket veya arama.
- Tek kişilik loopback kurulumunda, hiç kullanıcı yokken, giriş istenirse ya da bir özellik bozulursa.
- Token'lar veya oturum kimlikleri veritabanında düz metin olarak saklanırsa.
- Yeni bir API ucu eklendiğinde izin eşlemesi unutulur ve uç açık kalırsa.

## Kısıtlar

- Yeni npm paketi eklenmez. Gerekirse önce kullanıcıya sorulur. Google OIDC Node'un kendi `fetch` ve `crypto` modülleriyle yazılır.
- Google client ID ve secret'ı kullanıcı sağlar. `~/.ai-cockpit/` altında bir yapılandırma dosyasından ya da ortam değişkeninden okunur. Repoya girmez.
- Mevcut güvenlik katmanı (`server/lib/security.js`: Host izin listesi, CORS, `tokenGuard`, `hookGuard`, `remotePushGuard`) korunur. Yeni katman onun üstüne gelir.
- Pre-commit kancası tam test paketini çalıştırır. `--no-verify` kullanılmaz.
- Repoda ve commit'lerde başka iç projelerin adı geçmez. Commit'lerde AI imzası bulunmaz.
- Arayüz metinleri i18n dosyalarına girer (tr ve en).

## Seçilen yaklaşım ve diğerleri

- **A) Tek merkez kokpit. Seçildi.** Ortak sunucudaki kokpit kullanıcıları, Google girişini, rolleri, proje erişimini ve kişiye özel ajan token'larını tutar. Kendi makinesinde çalışan kişi, ajanını kendi token'ıyla merkeze bağlar. Bugünkü 4821 portu, hook yolu ve SSH çekme yolu aynen kalır. En az yeni parça bu yaklaşımda.
- **B) Federasyon.** Herkes kendi kokpitini çalıştırır, merkez bunlardan veri toplar. İki kopya veri, iki kopya yetki ve çakışma çözümü gerektirir. Bugünkü ihtiyaç için ağır.
- **C) Girişi bir vekil sunucuya bırakmak** (oauth2-proxy gibi). Kuruluma dış bir bileşen ekler. Proje süzgecinin yine uygulama içinde yazılması gerekir, yani kazanç küçük.

## Tasarım

### 1. Çalışma kipleri

- **Tek kişilik kip:** `users` tablosu boş. Davranış bugünküyle birebir aynı. `tokenGuard` ve `DASHBOARD_TOKEN` olduğu gibi çalışır. Giriş ekranı ve süzgeç yoktur.
- **Çok kullanıcılı kip:** En az bir etkin kullanıcı var. Arayüz ve `/api/*` için oturum zorunlu olur. İstisnalar: `/health`, `/openapi.json`, `/docs` ve `/api/auth/*`.
- **Geçiş:** İlk yönetici komut satırından açılır: `ai-cockpit user add <eposta> --role admin`. Komut, tek kişilik kipten çok kullanıcılı kipe geçişi başlatır.
- **`DASHBOARD_TOKEN`** çok kullanıcılı kipte "sistem" kimliği olarak kalır: yönetici yetkisi, tüm projeler. CLI ve otomasyon için. Benim kararım: mevcut betikleri kırmamak için. İsteyen bu değişkeni kaldırarak kapatır.

### 2. Kimlik ve giriş (Google OIDC)

**Uçlar:**
- `GET /api/auth/google/start`: `state`, `nonce` ve PKCE `code_verifier` üretir. Bunları kısa ömürlü, imzalı bir çerezde saklar ve kullanıcıyı Google'a yönlendirir.
- `GET /api/auth/google/callback`: Kodu, Google'ın token adresinde TLS üzerinden takas eder. `id_token` doğrudan bu adresten geldiği için imza doğrulaması atlanır (OIDC Core 3.1.3.7).

**Callback'te doğrulananlar:** `iss`, `aud`, `exp`, `nonce`, `email_verified`. E-posta `@profelis.com.tr` ile bitmeli ve `hd` alanı `profelis.com.tr` olmalı. İzin verilen alan adı yapılandırmadan okunur.

**Kullanıcı eşleşmesi:**
- E-posta `users` tablosunda varsa ve kullanıcı etkinse oturum açılır.
- E-posta yoksa kullanıcı **üye** rolüyle ve **tüm projelere** erişimle otomatik oluşturulur. Benim kararım: "herkes her şeyi görsün" ile başlama isteğine uyuyor. Yönetici sonradan daraltır.
- Pasif kullanıcı giriş yapamaz.

**Oturum:**
- 32 baytlık rastgele bir kimlik üretilir. Veritabanında `sha256` özeti saklanır.
- Kimlik `cockpit_session` çerezinde taşınır: httpOnly, SameSite=Lax, HTTPS'te Secure.
- Ömür 30 gün, kayan. `POST /api/auth/logout` oturumu siler. `GET /api/auth/me` mevcut kullanıcıyı, rolünü ve izinlerini döner.

**CSRF:** Çerezle gelen ve durum değiştiren istekler (`POST`, `PUT`, `PATCH`, `DELETE`) için `Origin` başlığı izinli host listesiyle karşılaştırılır. Bearer token'la gelen istekler bu kontrolden muaftır.

**Yapılandırma:** `~/.ai-cockpit/auth.json` dosyası ya da ortam değişkenleri. Alanlar: `google.clientId`, `google.clientSecret`, `google.redirectUri`, `allowedDomain`. Değişken adlarını kurucu seçer, `docs/DEPLOYMENT.md`'ye yazar.

### 3. Roller ve izinler

Roller kodda sabittir. Kullanıcıya rol atamak arayüzden yapılır.

| İzin | Yönetici | Ekip lideri | Üye | İzleyici |
|---|---|---|---|---|
| `veri:oku` (erişimi olan projelerde) | ✔ | ✔ | ✔ | ✔ |
| `proje:tumu` (proje süzgecini atlar) | ✔ | ✔ | | |
| `kosu:baslat` (run, flow, dispatch, iş tahtası eylemleri) | ✔ | ✔ | ✔ | |
| `onay:ver` (akış ve AG-UI onayları) | ✔ | ✔ | kendi koşusunda | |
| `token:kendi` (kendi ajan token'larını yönetmek) | ✔ | ✔ | ✔ | |
| `ayar:yaz` (settings, pricing, models, alerts, webhooks, cc-config, codex-config, remote-sources, import, updates) | ✔ | | | |
| `kullanici:yonet` (kullanıcı, rol, proje erişimi) | ✔ | | | |

**Uygulama:**
- `server/lib/permissions.js` dosyasında bir eşleme tablosu tutulur: `{ method, path deseni } -> izin`. `tokenGuard`'dan hemen sonra tek bir ara katman (`requirePermission`) bu tabloyu uygular.
- Tabloda karşılığı olmayan uç **403** döner.
- Bir test, Express router'larındaki her rotayı dolaşır ve hepsinin tabloda karşılığı olduğunu doğrular. Böylece yeni bir uç eklenip izni unutulursa test kırmızıya döner.
- Hangi ucun hangi izne düştüğünü kurucu belirler. Kural şu: okuma uçları `veri:oku`, yapılandırma uçları `ayar:yaz`, iş başlatan uçlar `kosu:baslat`.

### 4. Proje anahtarı (`project_key`)

`server/lib/project-key.js` dosyasındaki `projectKey({ remoteUrl, cwd, machine })` fonksiyonu:

- **Remote adresi varsa**, şu biçimlerin hepsi `host/yol` biçimine çevrilir:
  - `git@host:a/b.git`
  - `https://host/a/b(.git)`
  - `ssh://git@host:port/a/b`

  Host küçük harfe çevrilir. `.git` soneki ve sondaki `/` atılır. İç içe GitLab grupları korunur. Örnek: `git.profelis.com.tr/grup/alt/proje`.
- **Remote yoksa:** `yerel:<makine>:<repo kökü>`. Repo kökü `repo-label.js`'teki `repoKey(cwd)` ile bulunur. Uzaktan gelen veride makine adı kaynağın etiketidir.
- **Hiçbiri yoksa:** `null`. Böyle kayıtları yalnız `proje:tumu` izni olanlar görür.

**Sütunlar:** `project_key TEXT` ve `owner_user_id TEXT` şu tablolara eklenir: `sessions`, `dashboard_runs`, `flow_runs`. Dispatch kayıtları da aynı iki alanı taşır. Dispatch'ler veritabanında değil dosyada tutuluyorsa, alanlar dosyadaki kayda eklenir. `agents`, `events` ve `token_usage` bu bilgiyi `session_id` üzerinden alır, yeni sütun almaz.

**İndeks:** `sessions(project_key)` ve `sessions(owner_user_id)`.

**Migration:** Mevcut kayıtlarda `project_key`, `repo_remote_url` ve `cwd` alanlarından doldurulur. `owner_user_id` boş kalır ("sahipsiz"). Sahipsiz kayıtlar "Benim işlerim" filtresinde görünmez, "Herkes" filtresinde görünür.

**İş tahtası:** Görevlerin `project_key` değeri, `community.json`'daki `provider`, `host` ve `repo` alanlarından üretilir. Self-hosted GitLab desteği zaten var (`community.js:93`, `glab --hostname`).

### 5. Veriyi kişiye bağlama

- **Kişiye özel ajan token'ı.** `agent_tokens` tablosunda tutulur: `id`, `user_id`, `label`, `token_hash`, `created_at`, `last_used_at`, `revoked_at`.
  - Kullanıcı token'ı Profil sayfasında üretir. Token yalnız bir kez gösterilir.
  - `ai-cockpit-agent connect <url> <token> <fingerprint>` komutu değişmez.
  - `hookGuard` ve `remotePushGuard` önce ortak token'ı kontrol eder, eşleşmezse `agent_tokens` tablosuna bakar. Eşleşen token'ın sahibi `req.user` olur. İçeri alınan oturumların `owner_user_id` alanı bu kullanıcıya yazılır.
  - İptal edilen token anında reddedilir.
- **Ortak hook token'ı ve token'sız yerel loopback hook'ları.** Sahip, yapılandırmadaki `localOwnerEmail` değeridir. Bu değer yoksa sahip `null` olur. Benim kararım: sunucuyu çalıştıran kişinin kendi oturumları kendisine yazılsın.
- **SSH ile çekme (`remote_sources`).** Tabloya `user_id` sütunu eklenir. Yönetici her kaynağı bir kişiye bağlar. O kaynaktan çekilen oturumlar bu kişiye yazılır.
- **Kokpitte başlatılan işler** (run, flow, dispatch). Sahip, isteği yapan `req.user` olur.

### 6. Proje bazlı erişim

**Tablo:** `project_access(user_id, project_key, PRIMARY KEY(user_id, project_key))`. Ayrıca `users` tablosunda `all_projects INTEGER` bayrağı bulunur. Yeni kullanıcıda bu bayrak `1` olur.

**Kapsam yardımcısı:** `scopeFor(user)` şunu döner:
- `null`: kısıtsız. Kullanıcı tek kişilik kipte, sistem token'ıyla gelmiş, `proje:tumu` izni olan bir rolde ya da `all_projects=1` ise.
- Aksi halde erişimi olan `project_key` değerlerinin kümesi.

**Süzgecin uygulanacağı yerler.** Her yerde aynı yardımcı kullanılır. Sorgularda `project_key IN (...)`, `session_id` üzerinden gelen tablolarda `JOIN sessions` ile:

- sessions, agents ve events uçları (liste, detay, transcript, arama)
- stats, analytics, token kullanımı ve maliyet özetleri
- run, flows, dispatches, worktrees, decisions
- memory-map, rereads, telemetry, agent-lanes. Hangisinin oturum verisine dayandığını kurucu belirler.
- community: iş tahtasının projesine erişimi olmayan kullanıcı tahtayı göremez.
- import, export ve veri aktarımı. Dışa aktarma yalnız kapsamdaki kayıtları içerir. İçeri aktarma `ayar:yaz` izni ister.
- detay uçları: kapsam dışındaki bir kaydın kimliğiyle istek gelirse **404** döner, 403 değil. Böylece o kaydın var olduğu bile sızmaz.

**WebSocket:**
- Bağlantı kurulurken çerez veya token doğrulanır ve kullanıcı bağlantıya iliştirilir.
- `broadcast(type, data)` her bağlantı için yükün `project_key` değerine bakar. Yükte `project_key` yoksa `session_id` üzerinden bulur. Kapsam dışındaki olay o bağlantıya gönderilmez.
- Proje anahtarı bulunamayan olaylar yalnız kısıtsız kullanıcılara gider.

**"Benim işlerim" filtresi:** İstemcide genel bir anahtardır: `?owner=me`. Sunucu bu parametreyi `owner_user_id = req.user.id` koşuluna çevirir. Bu bir görünüm filtresidir, güvenlik sınırı değildir. Güvenlik sınırı proje süzgecidir.

### 7. Arayüz

- **Giriş sayfası:** Tek bir "Google ile giriş" düğmesi ve hata durumları (yanlış alan adı, pasif hesap).
- **Üst çubuk:** Kullanıcı adı, rol ve çıkış. Bunun yanında "Benim işlerim / Herkes" anahtarı. Tercih yerelde saklanır.
- **Kullanıcılar sayfası** (`kullanici:yonet` izni gerekir): Kullanıcı listesi, rol seçimi, etkin/pasif durumu, git kullanıcı adı, son giriş, "tüm projeler" anahtarı ve proje erişim listesi. Proje listesi, veritabanındaki farklı `project_key` değerlerinden gelir.
- **Profil sayfası:** Ad, git kullanıcı adı ve ajan token'larım (üret, etiketle, iptal et). Token üretilince `ai-cockpit-agent connect` komutu kopyalanabilir biçimde gösterilir.
- **Uzak kaynaklar formu:** Kişi seçimi eklenir.
- **Kapsam dışı durumu:** Kapsam dışı bir kayda yönlenen bağlantıda "bulunamadı" ekranı gösterilir.

Mevcut bileşen ve stil kalıpları kullanılır. Yeni bir görsel dil getirilmez.

### 8. İş tahtası eşleşmesi

`users.git_username` alanı, GitHub ve GitLab'daki görev atananlarıyla (`assignees[].login` / `username`) eşleşir. "Benim görevlerim" ölçütü, `gh`/`glab` çıktısındaki kullanıcı yerine giriş yapan kullanıcının `git_username` değeridir. Ekip lideri tahtada görevleri kişilere bu eşlemeyle atar.

## Test ve doğrulama

- `project-key.js` için birim testleri: GitHub ve GitLab'ın SSH, HTTPS ve `ssh://` biçimleri, iç içe gruplar, port içeren adresler, remote olmayan klasör.
- OIDC callback testleri. Google token adresi sahte bir sunucuyla taklit edilir. Kapsanacak durumlar: yanlış alan adı, `email_verified=false`, `nonce` uyuşmazlığı, süresi dolmuş `state`, pasif kullanıcı, otomatik oluşturma.
- İzin tablosunun bütünlük testi: her rotanın bir izni olmalı. Ayrıca her rolün temsilî uçlarda aldığı 200/403 yanıtları.
- Proje süzgeci testleri. Fikstür: iki proje (P1, P2), P1'e erişimi olan bir üye. Süzgecin uygulandığı her uç için "P2'nin kaydı dönmüyor" testi yazılır, detay uçlarında 404 beklenir. WebSocket'te de P2 olayının gelmediği doğrulanır.
- Tek kişilik kip testleri: kullanıcı yokken mevcut test paketi hiç değişmeden geçmeli.
- Token testleri: ajan token'ıyla gelen hook'un sahibi doğru yazılıyor mu, iptal edilen token reddediliyor mu.
- Tam test paketi yeşil olmalı. Tarayıcıda kontrol edilecek akış: giriş, rol değişimi, proje kısıtlama, "Benim işlerim" filtresi.
  - Gerçek Google girişi kullanıcının vereceği bilgilerle yapılır.
  - O bilgiler gelene kadar tarayıcı kontrolü, yalnız testte açılan bir oturum enjeksiyonu yoluyla yapılır. Bu yol üretimde kapalıdır.

## İnceleme sonrası kararlar (benim kararlarım, düzeltilebilir)

1. **Sunucu diski ve hesapları.**
   - `run` altındaki `/cwds`, `/files` ve `/binary` uçlarıyla iş başlatan uçlar `cwd` alır. Bu `cwd`, `projectKey` ile çözülür. Kullanıcının o projeye erişimi yoksa istek 403 döner. Dosya okuma da yalnız erişimi olan proje köklerinin altında yapılabilir.
   - `cc-config` ve `codex-config` `ayar:yaz` iznine bağlanır. Okumaları da bu izne dahildir.
   - Merkezde başlatılan işler, sunucudaki Claude, Codex ve Cursor hesaplarıyla çalışır, yani maliyet sunucu hesabına yazılır. Bu durum yaklaşım A'nın doğal sonucudur. Maliyet `owner_user_id` alanı üzerinden kişiye göre raporlanır.
2. **Diğer sızıntı yolları kapsamda.**
   - `push_subscriptions` tablosuna `user_id` sütunu eklenir. Bildirimler yalnız ilgili projeye erişimi olan kullanıcılara gider.
   - `alert_events` proje süzgecinden geçer. Alert kuralları, webhook'lar ve `/api/metrics` `ayar:yaz` iznine bağlanır.
   - `suggestions` proje süzgecinden geçer.
   - Ham sorgu çalıştıran uçlar (`readonly-query`), `data-transfer` ve `server/mcp` yalnız yöneticiye açık olur. Ham SQL çalışan yerde süzgeç uygulanamaz.
3. **Onay hakkı.** "Kendi koşusu" ölçütü, kaydın `owner_user_id` alanıdır. Token sahibi bu alana zaten bu değeri yazdığı için iki kaynak aynı sonucu verir. Sahibi olmayan kayıtlarda yalnız yönetici ve ekip lideri onay verebilir.

## Yayın

- **Adres:** `https://kokpit.profelis.com.tr`. Kokpit şirket sunucusunda çalışır. HTTPS'i önündeki nginx sağlar. Kokpit `127.0.0.1` adresine bağlanır, nginx gelen isteği oraya iletir.
- **Google dönüş adresi:** `https://kokpit.profelis.com.tr/api/auth/google/callback`. Bu adres Google Cloud'daki OAuth istemcisine yetkili yönlendirme adresi olarak eklenir.
- **İzinli host listesi:** `DASHBOARD_ALLOWED_HOSTS=kokpit.profelis.com.tr`. CSRF kontrolünde beklenen origin `https://kokpit.profelis.com.tr` olur.
- **Vekil sunucu başlıkları:** Express'te `trust proxy` yalnız loopback için açılır. Çerezin `Secure` bayrağı `X-Forwarded-Proto: https` başlığına göre verilir. nginx örnek ayarı (WebSocket yükseltmesi dahil) `docs/DEPLOYMENT.md`'ye yazılır.
- **4821 portu:** Uzak ajanların bağlandığı bu port kendi TLS'iyle bugünkü gibi kalır. Nginx'in arkasına alınması bu fazın kapsamında değil.
- **Yerel testler:** `http://localhost:4820` kullanılır. Bu adreste `Secure` bayrağı kapalıdır.

## Kurucuya bırakılanlar

- İzin tablosundaki her ucun tam eşlemesi (bölüm 3'teki kurala göre).
- Hangi analiz ve görselleştirme uçlarının oturum verisine dayandığının çıkarılması ve süzgecin oralara uygulanması.
- Dispatch kayıtlarının saklandığı yer (dosya ya da tablo) ve iki alanın oraya nasıl ekleneceği.
- Yapılandırmadaki ortam değişkeni adları.
- İstemcide yönlendirme ve sayfa yerleşimi, mevcut kalıplara uyarak.
