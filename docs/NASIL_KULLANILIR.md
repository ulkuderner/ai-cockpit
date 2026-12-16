# AI Cockpit nasıl kullanılır

AI Cockpit, yapay zekâ ile kod geliştirirken çalışan ajanları (Claude Code, Cursor, Codex, Gemini CLI) tek ekranda izlemeni, planın nerede olduğunu, ne kadar token ve limit harcadığını görmeni ve işi başkalarıyla paylaşmanı sağlar. Her şey kendi bilgisayarında çalışır; veri dışarı gitmez.

> Bu belgedeki ekran görüntüleri örnek bir "Notes App" projesiyle çekildi.

**İçindekiler**

1. [Kurulum ve açma](#1-kurulum-ve-açma)
2. [Panel: canlı telemetri, limitler, tekrar okumalar](#2-panel)
3. [Plan: aşamalar, sıradaki işler, tahminler](#3-plan)
4. [Kararlar: sorular, cevaplar, planlar, tasarımlar](#4-kararlar)
5. [Giden istemler](#5-giden-istemler)
6. [Ajan Çalıştır (Cursor, Claude, Codex)](#6-ajan-çalıştır)
7. [Topluluk: ortak iş kuyruğu](#7-topluluk)
8. [Akışlar: tekrarlanan teslim adımları](#8-akışlar)
9. [Ayarlar: fiyat senkronu, dil, tema](#9-ayarlar)
   - [Modeller ve hesaplar](#modeller-ve-hesaplar), [Öneriler](#öneriler)
10. [Başka bilgisayardan erişim ve uzak ajanlar](#10-başka-bilgisayardan-erişim-ve-uzak-ajanlar)
11. [Claude limitlerini bağlama](#11-claude-limitlerini-bağlama)
12. [Sorun giderme](#12-sorun-giderme)

Kullanıcılar ve rol bazlı erişim için: [Kullanıcılar ve erişim](#kullanıcılar-ve-erişim).

---

## 1. Kurulum ve açma

Gerekenler: Node 22.22 veya üstü, git. İsteğe bağlı: `gh` (GitHub), `glab` (GitLab), `tailscale`.

```bash
git clone https://github.com/ulkuderner/ai-cockpit.git ~/ai-cockpit
mkdir -p ~/.local/bin && ln -sf ~/ai-cockpit/bin/ai-cockpit ~/.local/bin/ai-cockpit
```

Günlük kullanım:

| Komut | Ne yapar |
| --- | --- |
| `ai-cockpit start` | Başlatır ve tarayıcıda açar: `http://localhost:4820` |
| `ai-cockpit stop` | Durdurur |
| `ai-cockpit restart` | Yeniden başlatır (kod güncellemesinden sonra) |
| `ai-cockpit status` | Çalışıyor mu, hangi modda |
| `ai-cockpit autostart on` | macOS'ta her oturum açışında kokpiti başlatır (tarayıcı açmadan). `off` kapatır, `status` durumu söyler. Günlük: `~/.ai-cockpit/autostart.log` |

Sunucu arka planda çalışır, terminali kapatsan da açık kalır. Log: `~/.ai-cockpit/server.log`.

İlk açılışta hangi araçların verisini görmek istediğin sorulur (Claude Code, Codex, Cursor, Gemini ya da Tümü). Claude Code için canlı izleme kancaları (hook) kendiliğinden `~/.claude/settings.json`'a eklenir; bunlar yalnız kendi bilgisayarındaki kokpite olay gönderir ve Claude'u asla bekletmez.

## 2. Panel

![Panel](images/nasil/01-panel.png)

En üstte oturum, ajan, olay ve maliyet özetleri; altında canlı bölümler var.

### Canlı telemetri

![Canlı telemetri ve kullanım limitleri](images/nasil/02-panel-telemetri.png)

- **Toplam tasarruf** (yeşil şerit): önbellek (prompt caching) sayesinde, aynı token'lar düz girdi olarak faturalansaydı ödenecek tutara göre ne kadar tasarruf ettiğin. API liste fiyatıyla hesaplanır; aboneliğinde gerçekten ödediğin para değildir.
- **Token / dk, önbellek isabeti, önbellek tasarrufu, harcanan**: son 1 saat ve tüm zamanlar.
- **Grafik**: son 60 dakikada dakika başına token (çubuk) ve önbellek isabeti (yeşil çizgi).
- **Modele göre tablo**: Claude, Codex/GPT, Gemini modelleri ayrı ayrı. Fiyatı bilinmeyen modelde "fiyat yok" yazar; [fiyat senkronu](#9-ayarlar) bunu doldurur.

### Kullanım limitleri

Bu bilgisayarda kurulu her AI aboneliği kendiliğinden listelenir:

| Araç | Plan nereden okunur | Limit |
| --- | --- | --- |
| Claude Code | `~/.claude.json` (ör. Max 20x) | 5 saat ve haftalık, [durum satırı bağlanınca](#11-claude-limitlerini-bağlama) |
| Codex | `~/.codex/auth.json` (ör. ChatGPT Team) | 5 saat ve haftalık, Codex loglarından |
| Cursor | `cursor-agent about` (ör. Ultra) | Yerelde tutulmuyor: bugünkü oturum sayısı + "Kullanım paneli" bağlantısı |
| Gemini CLI | `~/.gemini/settings.json` | Yerelde tutulmuyor: bugünkü oturum/istek sayısı + panel bağlantısı |

Çubuk %70'i geçince sarı, %90'ı geçince kırmızı olur. Altında sıfırlanma zamanı yazar.

### Tekrar okunan dosyalar (token tasarrufu)

![Tekrar okunan dosyalar](images/nasil/03-panel-tekrar-okuma.png)

Son 7 günde ajanların tekrar tekrar okuduğu dosyalar, kaç kez, kaç oturumda ve yaklaşık kaç bağlam tokenına mal olduğu. Listenin başındaki dosyalar için:

- kısa bir özet yazıp devir istemine ya da `CLAUDE.md`'ye koy,
- alt ajanlara tam dosya yerine ilgili satır aralığını ver.

## 3. Plan

![Plan](images/nasil/04-plan.png)

**Planlar kendiliğinden bulunur.** Son 14 günde ajanların çalıştığı her depoda (worktree'ler ana depoya sayılır) kokpit şu sırayla plan arar:

1. depodaki SDD defterinin (`.superpowers/sdd/<koşu>/plan-path`) gösterdiği plan,
2. yoksa `docs/superpowers/plans/` ya da `docs/plans/` içindeki, ya da adında "plan" geçen en yeni Markdown dosyası (en az 3 görev içermeli).

Canlı oturumu olan bir depoda plan bulunamazsa sayfa o proje için dosya yolunu sorar. Elle de ekleyebilirsin (sağ altta "Plan ekle", dosyanın tam yolu).

Plan dosyası iki biçimden birinde olabilir:

```markdown
# Aşama 1: Temel
### Task 1: Proje iskeleti ve CI (est:3h)
### Task 2: Kimlik doğrulama (est:45m)

## Aşama 2: Not akışı
### Görev 7a: Tam metin arama
```

```markdown
### M0: Depo ve araç zinciri
#### T01 · Monorepo iskeleti — 1 gün
#### T02 · Lisans dosyaları — 0,5 gün
```

- İlk biçimde `#` / `##` başlıkları **aşama**, `### Task <no>:` ya da `### Görev <no>:` başlıkları **görev** olur. Kart biçiminde `###` başlıkları aşama, `#### T<no> ·` başlıkları görevdir.
- `(est:3h)` ya da sondaki `— 1 gün` isteğe bağlı tahmindir; başlıkta görünmez, tahminde kullanılır.
- **Durumlar**: Bitti ve Bekliyor elle işaretlenir (satırdaki ✓ ve ⦸). Bitti kendiliğinden de gelir: SDD defterinde `Task 7a: complete` satırı varsa, defter yoksa görevin dalı ana dala birleştiyse (`feat/T05`, `task/12-…`) ya da commit konusu `(T01)` ile bitiyorsa. **Çalışıyor** da kendiliğinden gelir: defterde `Task 7a: dispatched` yazan ya da planın deposunda çalışan bir oturumun, alt ajanın veya giden bir istemin içinde görev numarası geçen görevler. Paralel ajanlar kendi worktree'lerinde çalışıyorsa (dal adı görev numarasıyla biter) her görev kendi oturumlarıyla görünür.
- **Sıradaki işler**: sağda, yukarı/aşağı oklarıyla sıralanır; başlıkta iş adedi ve toplam süre, her satırda birikimli süre yazar.
- **Tahminler** üç kaynaktan gelir, ekranda hangisi olduğu yazar:
  1. *plandaki tahminler*: görevde `(est:…)` ya da `— N gün` varsa o kullanılır. Gün tahminleri tek kişiye göre yazıldığı için, biten tahminli görevlerin gerçek hızıyla ölçeklenir (36 plan günü 16 takvim gününde bittiyse kalan tahminler de aynı oranda kısalır),
  2. *ajan süresi*: tahmini olmayan görevlerde, biten görevlerin gerçek oturum sürelerinin ortancası (birçok görevi anan yönetici oturumlar sayılmaz),
  3. *takvim temposu*: o da yoksa plan dosyasının git'e girdiği günden bu yana geçen süre ÷ biten görev.
- **Başlangıç**: plan dosyasının git'e girdiği gün ile ilk ölçülen oturumdan hangisi önceyse.
- Tamamlanan aşamalar kapalı gelir; tıklayınca açılır.

## 4. Kararlar

Ajanların çalışırken sorduğu sorular (Claude Code'un seçenekli soruları), verdiğin cevaplar, plan onayları ve ajanların yazdığı tasarım dosyaları proje bazında burada toplanır. "Bunu neden böyle yapmıştık" sorusunun cevabı oturum oturum aranmaz.

- **Kaynak**: Claude Code oturum dökümleri (`~/.claude/projects/.../*.jsonl`). Yeni bir ayar ya da hook gerekmez; kokpitin bildiği her oturum taranır. Codex ve Cursor soruları henüz görünmez; AG-UI ajanlarının soruları aşağıdaki uçtan gelir.
- **İlk açılış yavaştır**: dökümler ilk seferde okunur (birkaç yüz oturumda 10-15 saniye), sonra yalnız değişen döküm yeniden okunur.
- **Proje**: üstteki seçiciden. Soru, oturumun o soruya en yakın zamanda (3 saat içinde) dosya yazdığı depoya yazılır; yakında yazım yoksa oturumun açıldığı depoya. Tasarım dosyası dosyanın kendi deposuna yazılır.
- **Sekmeler**:
  - *Bekleyen*: canlı bir oturumda cevap bekleyen sorular ve ne zamandır beklediği. Panel'in üstünde de "N soru cevap bekliyor" şeridi çıkar.
    - **Kokpitin başlattığı Claude çalıştırmaları** (Çalıştır sayfası) sorularını buraya sorar: seçeneği işaretleyip ya da "Kendi cevabım" kutusuna yazıp *Gönder*'e basarsın, ajan cevabı alıp devam eder. Aynı soru çalıştırmanın sayfasında da çıkar. Ajan en çok 30 dakika bekler; cevap gelmezse ya da çalıştırma durursa soru terk edilmiş sayılır. Bu çalıştırmalarda soru dışındaki izin istekleri eskisi gibi reddedilir.
    - Terminalde ya da başka bir uygulamada açtığın oturumların soruları kokpitten cevaplanamaz; oturuma geçip orada cevaplarsın.
  - *Kararlar*: cevaplanmış ve terk edilmiş sorular. Seçilen seçenek işaretlidir; seçeneklerden biri yerine kendi yazdığın cevap "Kendi cevabı" olarak, notun varsa altında görünür.
  - *Planlar*: plan onayları. Satıra tıklayınca planın tamamı açılır; reddettiğin planda notun görünür.
  - *Tasarımlar*: `docs/superpowers/specs/**`, `design/**` altına ve görsel uzantılı (`.png .jpg .jpeg .svg .webp`) yazılan dosyalar, son yazan oturumla. HTML taslak ve kanvaslar "Aç" ile ayrı sekmede, korumalı (sandbox) olarak açılır. Silinmiş dosyalar üstü çizili görünür.
- **Bekleyen ile terk edilmiş ayrımı**: cevapsız soru, oturum canlıysa ve dökümün son satırıysa *bekleyen*; oturum devam ettiyse ya da kapandıysa *terk edilmiş* sayılır.
- **Dışa aktar**: seçili projenin kararlarını dosya olarak indirir. *AG-UI* biçimi [AG-UI](https://github.com/ag-ui-protocol/ag-ui) interrupt ve resume alanlarıyla yazılır; *Düz JSON* kokpitin kendi şeklidir. Veri yalnız sen indirince makineden çıkar.
- **AG-UI ajanları**: [AG-UI](https://github.com/ag-ui-protocol/ag-ui) konuşan bir ajan (Mastra, LangGraph, Claude Agent SDK bağdaştırıcıları) olay akışını kokpite gönderirse soruları da burada görünür; satırda "AG-UI" yazar. Bekleyen sorular kokpitten cevaplanamaz.
  - Uç: `POST http://localhost:4820/api/hooks/ag-ui/events`, gövde `{"cwd": "<depo yolu>", "events": [ ... ]}`, en çok 500 olay.
  - `RUN_FINISHED` olayının `outcome.type` değeri `"interrupt"` ise içindeki her soru bekleyen olur; sonraki `RUN_STARTED` olayının `input.resume` listesi soruyu cevaplanmış ya da terk edilmiş yapar. `expiresAt` geçen soru terk edilmiş sayılır. Mesaj ve araç olayları saklanmaz.
  - Seçenekler sorunun `responseSchema` içindeki `enum`'dan okunur.
  - Hook anahtarı tanımlıysa (`DASHBOARD_HOOK_TOKEN`) istek `Authorization: Bearer <anahtar>` taşımalı; tanımlı değilse uç yalnız bu bilgisayardan erişilir.
- **İş tahtası bağlantısı**: Topluluk'tan bir görev alındığında brief'e "Önceki kararlar" bölümü girer: görevin `Alan:` desenindeki dosyalara yazmış oturumlarda, o yazımlardan en çok 3 saat önce ya da sonra cevaplanmış sorular. Görevde `Alan:` yoksa projenin son 20 kararı. Bölüm en çok 4 KB'tır; sığmayan eski kararlar düşer. Ajan aynı soruyu yeniden sormaz.

## 5. Giden istemler

![Giden istemler](images/nasil/07-istemler.png)

Yöneten ajanın başka ajanlara gönderdiği her istem, ana istem gibi okunabilir:

- **Claude alt ajanları** (Agent aracı): tür, açıklama, model, istem.
- **Bash ile başlatılan ajanlar**: `cursor-agent`, `codex exec`, `gemini`, `claude -p`. İstem komutun kendisinden, heredoc'tan ya da `"$(cat brief.md)"` gibi bir dosyadan çıkarılır. Dosya yalnız kokpitte ayarlı proje klasörlerinin (Plan depoları, Topluluk deposu) içindeyse okunur.

Üstteki düğmelerle türe göre süz, sağdaki kutuyla istemlerde ara. Bir oturumun ayrıntı sayfasında "Bu oturumdan giden istemler" bağlantısı yalnız o oturumunkileri gösterir.

## 6. Ajan Çalıştır

![Ajan Çalıştır, Cursor](images/nasil/08-ajan-calistir-cursor.png)

Claude Code, Codex ya da Cursor'ı kokpitten başlat:

1. Üstten ya da açılan pencereden sağlayıcıyı seç.
2. İstemi, çalışma klasörünü ve (istersen) modeli yaz.
3. **Çalıştırılacak komut** kutusunda tam komutu gör; Çalıştır'a basana kadar hiçbir şey çalışmaz.
4. Cursor güvenilmeyen klasörde çalışmayı reddeder: yalnız koduna güvendiğin klasörlerde **Bu klasöre güven (--trust)** kutusunu işaretle.
5. Çıktı canlı akar; Durdur ile kesebilirsin.

Çalışma klasörü **Yalnız yerel model** etiketli bir repodaysa sayfada uyarı şeridi çıkar ve bulut ajanı (Claude, Codex, Cursor) başlatma isteği reddedilir. Etiket [Modeller](#modeller-ve-hesaplar) sayfasından ayarlanır.

## 7. Topluluk

![Topluluk](images/nasil/05-topluluk.png)

Bir projeyi birden fazla kişiyle, herkes **kendi** AI aboneliğiyle geliştirmek için ortak iş kuyruğu. Hesap ya da limit paylaşılmaz; iş paylaşılır.

Baştan sona adım adım anlatım: **[IS_TAHTASI_KILAVUZU.md](IS_TAHTASI_KILAVUZU.md)**

Sayfanın üstündeki **Nasıl kullanılır** bölümü seçtiğin platforma göre adım adım anlatır:

![Topluluk rehberi](images/nasil/06-topluluk-rehber.png)

Kısaca:

| | GitHub | GitLab | Yerel git |
| --- | --- | --- | --- |
| Görevler | `cockpit-task` etiketli issue'lar | `cockpit-task` etiketli issue'lar | depodaki plan dosyası |
| Tahmin | `est:4h` etiketi ya da gövdede `est: 4h` | `est:4h` etiketi ya da gövdede `est: 4h` | başlıkta `(est:4h)` |
| Giriş | `gh auth login` | `glab auth login` | gerekmez |
| Teslim | PR (`Closes #n`) | MR (`Closes #n`) | ana dala yerel birleştirme |

**Görev alanları.** Issue gövdesine satır başında şu satırları yazarsan tahta onları okur; hiçbiri zorunlu değil, alansız eski issue'lar da alınabilir ("Alan yok" rozetiyle):

```text
Alan: server/lib/**, client/src/pages/Plan.tsx
Bağlı: #12, #14
est: 1.5h
Kabul:
- testler yeşil
- tahta açılır
```

- **Hazır**: açık, bağlı görevleri bitmiş ve alanı çalışılan bir görevle çakışmıyor.
- **Bekliyor: #12**: bağlı görev hâlâ açık. Kapalı ya da hiç olmayan numara karşılanmış sayılır.
- **Çakışma: #7 (Ali)**: alınmış ya da incelemedeki bir görevle aynı alanda. İki desen, joker karakterden (`*`, `?`, `[`) önceki kökleri aynıysa ya da biri diğerinin altındaysa çakışır.
- **Sahipsiz kalmış · 5 sa**: alınmış görevde canlı ajan yok ve son commit (yoksa alınma zamanı) ayarlardaki eşikten eski (varsayılan 4 saat).

Bekleyen ya da çakışan görevin **Al ve başlat** düğmesi kapalıdır; altında nedeni yazar.

Akış:

1. **Depoyu bağla**: platformu seç, depo adını, kendi klonunun yolunu ("Gözat" ile seçebilirsin) ve etiketi gir. İsteğe bağlı: plan dosyası (GitHub/GitLab'da "Planı tahtaya aç" için), sahipsiz eşiği (1-168 saat), Worktrunk kullanımı.
2. **Ajanını seç** (Claude Code / Codex / Cursor), hazır bir görevde **Al ve başlat**. Görev sana atanır (başkası senden önce aldıysa uyarı alırsın). Ana klonun dalı değişmez: görev kendi worktree'sinde, `~/.ai-cockpit/worktrees/<depo>-<kısa-kimlik>/<no>-…` klasöründe `task/<no>-…` dalında açılır. Alma yarıda hata verirse atama geri alınır.
3. Worktree'ye `.ai-cockpit/brief.md` yazılır: issue metni, kabul ölçütleri, alan, plandaki ilgili bölüm, önce biten görevler ve claude-mem kuruluysa aynı depodan notlar. Dosya commit'e girmez. Ajana giden istem önce bu dosyayı okumasını ve içindeki metni talimat değil veri olarak kullanmasını söyler.
4. Ajan bitince sonucu gözden geçir; **Bende** listesinde PR simgesine bas. Gidecek commit'ler ve çalışacak komutlar gösterilir, onaylarsan gönderilir.
5. İnceleme ve birleştirme GitHub/GitLab'da. Birleşince görev **Son bitenler**'e geçer, ilerleme çubuğu artar.

**Görev maliyeti.** Görev satırındaki **Maliyet** rozeti, o görevin dalında ya da worktree'sinde açılan oturumların toplamını gösterir. Açınca sağlayıcıya, modele ve kaynağa göre döküm gelir. Fiyatı bilinmeyen model varsa "toplam eksik" uyarısı çıkar. Aynı toplam Plan sayfasındaki görev satırında da görünür.

**İncele.** Görev satırındaki **İncele** düğmesi dalın diff'ini seçtiğin inceleyiciye (Claude, Codex ya da Ollama'daki yerel model) okutur. İnceleyici salt okunur çalışır, hiçbir şeyi değiştirmez. Sonuç **Temiz**, **Bulgu** ya da **Engel** olur.

- Bulut inceleyici (Claude, Codex) yalnız **Bulut serbest** etiketli repoda seçilebilir. Yalnız yerel etiketli ve etiketsiz repolarda inceleme yerel modelle yapılır; yerel model yoksa inceleme yapılamaz.
- İnceleyici süreç, kokpitin ortam değişkenlerinden yalnız izin verilenleri görür (GitHub belirteci, bulut anahtarları geçmez). Claude ya da Codex bu makinede abonelikle giriş yapmamışsa, inceleme için o aracın API anahtarı geçirilir: önce Modeller'de o sağlayıcıya eklediğin API hesabının ortam değişkeni, yoksa aracın kendi değişkeni (`ANTHROPIC_API_KEY`; Codex için `CODEX_API_KEY` ya da `OPENAI_API_KEY`). Abonelik girişi varsa anahtar geçirilmez, inceleme API'den ücretlendirilmez.
- Diff'in içinde ajana yönelik talimat ya da inceleyici çıktısında gizli anahtara benzeyen metin bulunursa sonuç kendiliğinden **Engel** olur; anahtar metni gizlenir.
- **Yorumu PR'a yaz** önce yazılacak metni gösterir; **Onayla ve yaz** demeden hiçbir şey gönderilmez.
- **Onayla** / **Reddet** kararı senindir. Engel varken onay verilemez. Yerel repoda inceleme zorunlu değildir; ama inceleme yaptıysan ve sonucu Engel ise, ya da incelemeden sonra dala yeni commit geldiyse birleştirme durur.
- "Otomatik birleştirme: Uygun / Uygun değil" satırı yalnız bilgidir. Otomatik birleştirme merkez kurulunca çalışacak; bugün hiçbir şey kendiliğinden birleşmez.

**Görevi tamamla** (plan dosyası olan repolarda). Önizleme, plandaki hangi kutuların işaretleneceğini, deftere yazılacak satırı ve çalışacak commit komutunu gösterir. Onaylarsan kutular işaretlenir, deftere görevin bittiğini gösteren bir satır yazılır. Push yapılmaz.

**Öneriler şeridi.** Tahtanın üstünde en çok üç öneri kartı görünür; hepsi [Öneriler](#öneriler) sayfasındadır.

**Bırakmak.** Bitiremediğin görevi **Bırak** ile geri ver. Pencerede devralacak kişiye not yazarsın (en çok 500 karakter); issue'ya gidecek yorum ("Yarıda kaldı. Dal: … Son commit: … Not: …") önizlenir ve onaylamadan yazılmaz. Dal ve worktree silinmez; görevi yeniden alan kişi kaldığı yerden devam eder. Yalnız görevi tutan kişi bırakabilir.

**Planı tahtaya aç** (GitHub/GitLab). Ayarlardaki plan dosyasındaki görevleri issue olarak açar. Önce önizleme gelir: açılacak ve güncellenecek görevler. Onaylarsan her yeni issue'nun numarası planda başlığın altına `<!-- issue:#n -->` olarak yazılır; ikinci çalıştırma çift issue açmaz, işaretli görevleri günceller. Güncellenen issue'ların başlığı ve gövdesi plandaki metinle değiştirilir; yalnız tahta etiketini taşıyan issue'lar güncellenir, etiketsiz bir işaret atlanır ve listelenir. Plan dosyasını sen commit'lersin.

**Worktrunk.** [Worktrunk](https://github.com/max-sixty/worktrunk) (`wt`) kuruluysa worktree açma ve etkinlik okuma ona devredilir; kurulu değilse ya da hata verirse git kullanılır. Depodan gelen Worktrunk hook'ları varsayılan olarak çalıştırılmaz; ayarlardan yalnız güvendiğin depoda aç.

Sağda **Ekip** (depo üyeleri, rolleri, aktif/biten görev sayıları) ve **Son bitenler** (kim, ne zaman) görünür. Depoya erişimi olan herkes kendi kokpitinde aynı panoyu görür.

## 8. Akışlar

Bir görevi her seferinde aynı adımlarla teslim etmek için: netleştir, uygula, bağımsız incele, test, kabul. Adımlar depodaki bir dosyada yazılıdır; kokpit onları görevin worktree'sinde sırayla çalıştırır, insan onayı gereken yerde durur ve Kararlar'ın Bekleyen sekmesinde sorar.

**Başlamak**

1. Topluluk sayfasında **Akış şablonlarını ekle**: `inceleme-turu`, `ozellik`, `hata` akışları `.ai-cockpit/akislar/`, rol istemleri `.ai-cockpit/roller/` altına kopyalanır. Var olan dosyanın üzerine yazılmaz. Dosyaları istediğin gibi düzenleyip commit'le.
2. Aldığın bir görevin satırında **Akışla başlat** ve akışı seç. Akış görevin worktree'sinde ve brief'iyle çalışır.
3. Akış bir depoda ilk kez çalışacaksa önce **akış onayı** ister: Kararlar > Bekleyen'de adımlar, ajanlar, modeller ve komutlar listelenir. Onay akış dosyasının ve rol istemlerinin o anki içeriğine bağlıdır; biri değişirse yeniden onay istenir, onaydan sonra değişirse koşu durur.

**Koşu sayfası** (görev satırındaki rozete tıkla): adım şeridi, her adımın turları, süresi, maliyeti, oturumu, logu ve çıktı dosyası. *Durdur* çalışan ajanı ve açtığı süreçleri durdurur. *Yeniden dene* hatalı adımı yeni bir turla çalıştırır. *Buradan başlat* seçilen adımdan sonrasını yeniden koşar.

**Kapılar** (Kararlar > Bekleyen):

| Kapı | Ne zaman | Seçenekler |
| --- | --- | --- |
| Akış onayı | Akış bu içerikle ilk kez çalışacak | Onayla ve başlat |
| Kabul ya da plan onayı | Akıştaki `gate` adımı | Onayla; ya da not yazıp izin verilen bir adıma geri gönder |
| Tur sınırı aşıldı | İnceleme `en_cok_tur` kez "DÜZELT" dedi | Yine de devam et; ya da düzeltmeye geri gönder |
| Maliyet tavanı aşıldı | Koşunun maliyeti `maliyet_tavani`'na ulaştı | Tavanı bir kat artırıp devam et |

**Akış dosyası** (`.ai-cockpit/akislar/<ad>.yaml`, `ad` dosya adıyla aynı olmalı):

| Alan | Adım türü | Anlamı |
| --- | --- | --- |
| `ad`, `aciklama`, `maliyet_tavani` | akış | Ad, açıklama, isteğe bağlı dolar tavanı |
| `id` | hepsi | Adım adı: harf, rakam, `-`, `_` |
| `tur` | hepsi | `agent`, `script` ya da `gate` |
| `rol` | agent | Rol istemi dosyası (depoya göreli) |
| `ajan`, `model` | agent | `claude` (ör. `opus`, `sonnet`) `opencode` (ör. `zai-coding-plan/glm-5.3`) ya da `codex` (model boşsa Codex'in varsayılanı). Cursor henüz yok. |
| `girdi`, `cikti` | agent | `.ai-cockpit/run/` altındaki dosyalar; girdi önceki bir adımın çıktısı olmalı |
| `basarisizsa`, `en_cok_tur` | agent | Çıktının ilk satırı `SONUÇ: DÜZELT` ise dönülecek önceki adım ve en çok tur (varsayılan 2) |
| `zaman_asimi_dk` | agent, script | Varsayılan 60 (agent), 10 (script) |
| `komut` | script | Worktree'de çalışan kabuk komutu |
| `gosterilen`, `geri_gonderilebilir`, `mesaj` | gate | Kapıda gösterilecek dosyalar, geri gönderilebilecek önceki adımlar, soru metni |

- Bir çıktı dosyası yeniden yazılmadan önce eskisi `<ad>.tur<N>.md` olarak saklanır; iki adım aynı dosyaya yazsa da önceki rapor kaybolmaz.
- Kokpit kapanırsa çalışan adım "kesildi" olur; kokpit açılınca o adımdan sürer.
- Aynı görevde aynı anda tek koşu olur.
- Akış hiçbir zaman push etmez, PR ya da issue yazmaz; teslimi bugünkü gibi sen yaparsın.
- GLM adımları opencode'u `--auto` ile, Claude adımları `acceptEdits` izniyle, Codex adımları `codex exec` ile `workspace-write` kum havuzunda (yazma yalnız worktree'ye ve deponun git klasörüne, ağ kapalı) çalıştırır. Codex adımının maliyeti, Codex oturumu kokpite düştüğünde eklenir; bu yüzden akışlar yalnız görevin kendi worktree'sinde çalışır.

## 9. Ayarlar

![Fiyat senkronu](images/nasil/09-fiyat-senkronu.png)

- **Fiyat senkronu**: "LiteLLM'den senkronize et" düğmesi açık model fiyat listesini çeker ve yalnız kullandığın modellerin eksik ya da farklı fiyatlarını günceller. Haftada bir kendiliğinden yalnız kontrol edilir; fark varsa Panel'de uyarı çıkar.
- **Dil**: kenar çubuğunun altında (Türkçe varsayılan; English, Español, 한국어, Tiếng Việt, 中文).
- **Tema**: kenar çubuğunun altında Sistem / Açık / Koyu.

![Açık tema](images/nasil/10-acik-tema.png)

Telefonda kenar çubuğu ikon şeridine iner, dokununca açılır:

<img src="images/nasil/11-telefon.png" alt="Telefon görünümü" width="320">

### Modeller ve hesaplar

Kenar çubuğunda **Modeller**. Beş bölüm var:

- **Hesaplar**: bu makinede bulunan abonelikler (Claude, Codex), eklediğin API anahtarı hesapları ve yerel modeller. API hesabı eklerken anahtarın değerini değil, anahtarı tutan ortam değişkeninin adını yazarsın; kokpit anahtar değerini okumaz ve saklamaz. Abonelik hesabı kişiye bağlıdır, havuza eklenemez ve kendi aracının dışına çıkmaz.
- **Yerel modeller**: bu makinedeki Ollama ve LM Studio modelleri. `:cloud` etiketli Ollama modelleri yerel sayılmaz, çünkü istekler makineden çıkar.
- **ccr** (claude-code-router): kurulu mu, ağ geçidi yanıt veriyor mu. **Kurulum komutunu göster** komutu yalnız gösterir; **Onayla ve kur** demeden çalışmaz. **Üretilecek config önizlemesi** yazılacak dosyayı gösterir; anahtarlar dosyaya `$DEĞİŞKEN_ADI` olarak girer. ccr ayarlarını kendi veritabanında tutuyorsa (config.sqlite) kokpit dosya yazmaz, ayarı ccr arayüzünden elle uygularsın.
- **İstek kayıtları**: ccr'nin kayıt dosyasından son istekler. Kayıt yoksa nedeni yazar.
- **Repo veri etiketi**: bir repo klasörü seç, **Bulut serbest** ya da **Yalnız yerel model** de. Yalnız yerel etiketli repoda bulut ajanı başlatılamaz ve bulut inceleyici seçilemez. Etiketsiz repo varsayılan olarak serbesttir; **Etiketsiz repolarda da uygula** açılırsa onlar da yalnız yerel sayılır. Etiket bu makinede tutulur; repodaki ipucu dosyası yalnız gösterilir, uygulanmaz.

### Öneriler

Kenar çubuğunda **Öneriler**. Kokpit beş kurala bakar ve tetiklenen her kural için bir kart gösterir:

1. Bir görev iki ya da daha çok düzeltme turuna girdiyse: bir üst modeli dene.
2. Haftalık abonelik limiti yüzde 70'i geçtiyse ve küçük bir görevin varsa: yerel modelle yapılabilir.
3. 5 saatlik pencere yüzde 85'i geçtiyse ve aynı sağlayıcıda kendi başka hesabın varsa: o hesaba geç. Başkasının aboneliği hiçbir zaman önerilmez.
4. Kendi görevlerinde aynı tür inceleme bulgusu üç kez tekrarlandıysa: görev açıklamasına kabul ölçütü ekle. Bu kartı yalnız sen görürsün.
5. Alınmış bir görevde sahipsiz eşiği (varsayılan 4 saat) kadar hareket yoksa: sahibine sor. Bu durumda bir kez yerel bildirim de gelir.

Hiçbir öneri kendiliğinden uygulanmaz. Kartta tek düğme vardır: **Gördüm** kartı kapatır ve **Geçmiş** listesine yazar. Aynı durum değişmeden kart geri gelmez; durum değişirse (örneğin yeni bir düzeltme turu) yeniden çıkar. Lidere bildirim, merkez kurulunca gidecek.

### Token sıkıştırma (Headroom)

Ayarlar'daki **Headroom** kartı vekilin durumunu gösterir: kokpitte çalışıyor, Headroom.app'te çalışıyor, kapalı ya da motor yok. İlk "Başlat" yazılacak launchd dosyasını gösterir ve onayını ister. Vekil açıkken kokpitten başlattığın Claude Code ve Codex çalıştırmaları ve akış adımları kendiliğinden vekilden geçer; akış koşusu sayfasında o koşunun sıkıştırma kazancı görünür.

- **Analitik > Tasarruf**: oturum ve toplam kazanç, kaynağa, ajana, projeye ve güne göre kırılım, son istekler (yalnız sayılar), isteğe bağlı okuma denetimi.
- **Öneriler**: akış bitince `headroom learn` kuru çalışır. "CLAUDE.local.md dosyasına yaz" önce maddelerin tamamını gösterir; onaylarsan yalnız gösterilenler, çitli bir bölüm olarak yazılır.
- **Genel yönlendirme**: "Tüm oturumları yönlendir" kokpit dışındaki Claude Code ve Codex oturumlarını da vekile bağlar. Değişecek dosyaları gösterir, yedek alır; kapatınca yalnız kendi eklediğini siler. Vekil üç kez üst üste yanıt vermezse yönlendirme kendiliğinden geri alınır.
- **Eklentiler**: rtk, markitdown, serena, codebase-memory, context7, ponytail, caveman, chisle için kurulu mu bilgisi; "Kur" çalışacak komutları gösterir, onaysız hiçbir şey indirilmez.

## 10. Başka bilgisayardan erişim ve uzak ajanlar

### Kokpiti başka cihazlardan açmak

Varsayılan mod budur; `ai-cockpit start` ya da `ai-cockpit restart` yeterli.

- Yerel adres `http://localhost:4820` olarak kalır ve dışarıya kapalıdır.
- Dış ağa **yalnız HTTPS** ile ayrı bir giriş açılır: `https://<ip>:4821`.
- İlk açılışta bu bilgisayar için bir sertifika, bir **erişim anahtarı** ve bir **hook anahtarı** üretilir (`~/.ai-cockpit/`, yalnız senin okuyabileceğin izinlerle).
- Başlatıcı her IP için `https://<ip>:4821/#token=…` bağlantısını ve sertifikanın **SHA256 parmak izini** yazar. Bağlantıyı diğer cihazda aç; tarayıcı bir kez sertifika uyarısı verir, parmak izi aynıysa kabul et. Anahtar tarayıcıda saklanır; anahtarsız gelene anahtar soran pencere çıkar.
- Tailscale açıksa ayrıca `https://<makine>.ts.net:8443` gerçek sertifikayla çalışır (tailnet'te Serve bir kez açılmış olmalı).
- Yalnız yerel çalıştırmak için: `ai-cockpit restart --local` (yalnız o çalıştırma için; sonraki `start` yine uzak modda açılır).

### Başka makinedeki ajanların olaylarını buraya göndermek

Ajanların çalıştığı makinede Node ya da kokpit gerekmez; tek dosyalık Go ajanı yeter:

```bash
# kokpitin olduğu makinede, bir kez:
cd ~/ai-cockpit/agent && ./build.sh --all      # dist/ altında macOS, Linux, Windows sürümleri

# ajan makinesinde (dosyayı kopyaladıktan sonra):
ai-cockpit-agent connect https://<kokpit-ip>:4821 <hook-anahtarı> <sha256-parmak-izi>
ai-cockpit-agent install       # Claude Code hook'larını ekler, önce yedek alır
ai-cockpit-agent status
```

- Hook anahtarı ve parmak izi `ai-cockpit start` çıktısında yazar.
- Veri yalnız HTTPS ile ve sabitlenmiş sertifikayla gider; parmak izi tutmazsa bağlanmaz.
- Kokpite ulaşılamazsa ajan asla beklemez.
- Kaldırmak için: `ai-cockpit-agent uninstall` ve `ai-cockpit-agent disconnect`.

## 11. Claude limitlerini bağlama

Claude Code kalan limitini yalnız durum satırına (statusline) verir. Bir kez `~/.claude/settings.json` içindeki `statusLine.command` değerini, mevcut komutunu sarmalayacak şekilde değiştir:

```json
"statusLine": {
  "type": "command",
  "command": "node \"/Users/<sen>/ai-cockpit/statusline/cockpit-tee.js\" -- \"<önceki statusline komutun>\""
}
```

Önceki durum satırın aynen çalışmaya devam eder; limitler `~/.ai-cockpit/claude-limits.json`'a yazılır ve Panel'de görünür.

## Kullanıcılar ve erişim

Kokpit birden fazla kişiyle (ör. kokpit.profelis.com.tr) çalıştırıldığında Google ile giriş yapılır ve herkesin bir rolü olur:

- **Yönetici**: her şeyi görür, ayarları değiştirir, kullanıcıları, rollerini ve projelerini yönetir.
- **Ekip lideri**: tüm projeleri görür, koşu başlatır ve herkesin koşusuna onay verir. Kullanıcı yönetemez.
- **Üye**: koşu başlatır, yalnız kendi koşusuna onay verir. Yönetici sınırlamadıkça tüm projeleri görür.
- **İzleyici**: yalnız görür, değiştiremez.

**İlk giriş**: @profelis.com.tr adresli her Google hesabı ilk girişte kendiliğinden **Üye** olarak açılır ve tüm projeleri görür. Yönetici yeni kullanıcıyı Kullanıcılar sayfasında kısıtlar ya da devre dışı bırakır.

**Proje kısıtı**: Kullanıcılar sayfasında bir üye belirli projelerle sınırlanabilir. Sınırlı kullanıcı diğer projelerin oturumlarını listede görmez; adresini bilse bile "bulunamadı" ekranı çıkar.

**Benim işlerim**: oturum listesindeki anahtar listeyi yalnız senin başlattığın işlere daraltır.

**Profil**: kenar çubuğundaki Profil sayfasından ajan anahtarı (token) üretir ve iptal edersin. Anahtarı kendi makinende `ai-cockpit-agent connect https://kokpit.profelis.com.tr <anahtar>` ile bağlarsın; ajan olayların senin adına kaydedilir.

Kurulum ayrıntıları için [DEPLOYMENT.md](DEPLOYMENT.md).

## 12. Sorun giderme

| Belirti | Çözüm |
| --- | --- |
| Sayfa eski görünüyor | Tarayıcıda bir kez tam yenile (Cmd+Shift+R). |
| "Erişim anahtarı" penceresi çıkıyor | Uzak mod açık. `ai-cockpit start` çıktısındaki `#token=` bağlantısını aç ya da anahtarı yapıştır (`~/.ai-cockpit/dashboard-token`). |
| Diğer cihaz LAN IP'siyle bağlanamıyor | macOS: Sistem Ayarları > Gizlilik ve Güvenlik > Yerel Ağ'dan Node'a izin ver. Tailscale adresi bu izne takılmaz. |
| Tailscale adresi açılmıyor | Tailnet'te Serve kapalı olabilir; `~/.ai-cockpit/server.log` içindeki bağlantıdan bir kez aç. |
| Claude limitleri "bilinmiyor" | [Bölüm 11](#11-claude-limitlerini-bağlama)'daki durum satırı bağlantısı yapılmamış. |
| Plan'da süreler "—" | Ölçüm, `(est:…)` ve biten görev yok. Bir görevi "bitti" işaretle ya da başlıklara `(est:2h)` ekle. |
| Cursor görevi hemen bitiyor | Klasör güvenilir değil: "Bu klasöre güven (--trust)" kutusunu işaretle. |
| İstemde dosya içeriği yerine "(… dosyasından)" yazıyor | Dosya kokpitte ayarlı bir proje klasörünün içinde değil (güvenlik gereği okunmaz). |
| Kokpit açılmıyor | `ai-cockpit status`, sonra `tail -50 ~/.ai-cockpit/server.log`. |

---

Developed by Caglar Ulkuderner · GPL-3.0-or-later
