# Zeko PDF – Telefon Sürümü (Geliştirici Notları)

iPhone'da Safari'den **Ana Ekrana Ekle** ile uygulama gibi kullanılan sürüm (PWA). Sürüm **1.2.0**
(23.12.2026). Kullanıcı kılavuzu: `KULLANIM.md`. Yayın: https://zvatan.github.io/zeko-pdf/
(depo: https://github.com/Zvatan/zeko-pdf).

Sürümler:
- **1.0.0** (22.12.2026): ilk sürüm.
- **1.1.0** (23.12.2026): **Belge tara** eklendi. Zeko Tara iPhone tarayıcısı taşındı
  (kaynak: `OneDriveDesktopprojelerzeko_pdf_scanner`). Ana ekran kartı ve **Sayfalar > Ekle > Belge tara**.
  Sihirli yoğunluk ölçeği yumuşatıldı (aşağıda).
- **1.1.1** (23.12.2026): Daha önce siteyi açmış tarayıcılarda Safari/PC sekmesinin "yükleniyor"da asılı kalması
  bildirildi. Gizli pencerede açılıyordu; yerelde yeniden üretilemedi. Service worker sağlamlaştırıldı:
  - Önbellekten okuma süreyle sınırlı (gezinmede 2,5 sn). Süre dolarsa dosya ağdan alınır.
  - Ağdan gelen yanıt hemen verilir; önbelleğe yazma arka planda sürer.
  - Eski önbellekleri silme, etkinleşmeyi en fazla 3 sn bekletir.
- **1.1.2** (23.12.2026): Service worker yalnızca kendi önbelleklerini siler (`zeko-app-*`, `zeko-vendor-*`).
  Önceden "zeko-" ile başlayan her önbelleği siliyordu; aynı adresteki Zeko Tara (`zeko-tara-*`) ve zekofoto
  (`zeko-foto-*`) önbellekleri de gidiyordu.
- **1.2.0** (23.12.2026): Arayüz yenilendi; kullanıcının isteği "mobil UI/UX güzelleştir".
  - Ana ekran: üstte iki büyük renkli eylem var (PDF aç, Belge tara). Araçlar renkli ikon karolu kartlar.
  - Son dosyalar: gerçek ilk sayfa küçük resmi gösterilir, yoksa PDF simgesi. Küçük resim artık açılışta ve
    kapanışta da üretilir; önceden yalnızca düzenlenip otomatik kaydedilen belgede üretiliyordu.
  - Daha anlaşılır boş durum; kilit simgeli gizlilik notu.
  - Belge ekranı: etkin sekmenin arkasında vurgu var. Araç ipucu alttaki iki satırlık yazı yerine sayfanın
    altında yüzen ve 4,5 sn'de solan bir baloncuk; belgeye daha çok yer kalır.
  - Sayfa yöneticisi: iki sütun, daha büyük küçük resimler (360 px).
  - Geçişler: belge sağdan kayarak açılır ve kapanır; sayfa yöneticisi ve tarama ekranı aşağıdan yükselir.
    Hareketi azalt ayarına uyulur.
  - Araç karosu renkleri `color-mix(currentColor)` ile açık ve koyu temaya uyar.
  - Testlerin dayandığı seçiciler korunur: `.open-card`, `.card.<ad>`, `.list .row`, `.tab`, `.tool[data-tool]`,
    `.pm-item`.
  - Dikkat: zvatan.github.io altındaki uygulamalar CacheStorage'ı, IndexedDB'yi ve depolama kotasını paylaşır.
  - Zeko Tara ve zekofoto etkinleşince kendileri dışındaki bütün önbellekleri siliyor (Zeko PDF'inkiler dahil).

## Mimari
- **Çekirdek:** Masaüstünün `zekopdf/core` modülleri hiç değiştirilmeden tarayıcıda çalışır:
  Pyodide 0.29.5 (Python 3.13) + PyMuPDF 1.28.2'nin WebAssembly derlemesi (PyPI'deki
  `pyemscripten_2025_0` tekerleği). PyMuPDF 2.x'in tarayıcı derlemesi yok; 1.28.2 ile 2.2 arasındaki API
  farklarını çekirdek kullanmıyor (denetlendi).
- **Uyumluluk katmanı (`py/`):**
  - `PySide6/QtCore.py`: `QObject`/`Signal` karşılığı (yalnız `document.py` kullanır).
  - `pikepdf.py`: `objects.py`'nin kullandığı içerik akışı ayrıştırma/yazma alt kümesi. Değişmeyen komutlar
    özgün baytlarıyla yazılır. Gerçek pikepdf ile 74 sayfada aynı komut dizisi ve aynı çizim doğrulandı.
  - `zekopdf_paths.py` → derlemede `zekopdf/paths.py` olur: `/tmp/zeko`, `/fonts`, `/tessdata`.
  - `zeko_mobile/api.py`: arayüzün çağırdığı işlevler (`dispatch`). Her çağrıdan sonra belge durumu
    döner: sayfa kimlikleri, geri al/yinele, değişen sayfalar.
  - `zeko_mobile/jobs.py`: uzun işler ayrı işçide (masaüstündeki `worker.py` görevleri): sıkıştırma,
    PDF→Excel, PDF→Word, PDF→resim, karşılaştırma. İptal = işçiyi kapatmak.
- **Arayüz (`web/`):** Derleme adımı yok (düz ES modülleri), sözdizimi denetimi için `node --check`.
  - `engine.js` / `engine-worker.js`: ana iş parçacığı ↔ Pyodide işçisi (iletiler, ilerleme, aktarım).
  - `viewer.js`: sayfa görüntüleyici.
    - Görünen sayfalar önce çizilir; görünenin ±1 sayfası tutulur.
    - Bir sayfanın tam çizimi en fazla 4 MP'dir; daha yakın planda görünen bölge ayrıca keskin çizilir.
    - İki parmakla yakınlaştırma, dokunma olaylarıyla (CSS dönüşümü, bitince yeniden çizim) yapılır.
    - Sayfa başına ölçek çarpanı (`p.k`): en yaygın sayfa genişliğinden geniş sayfalar ekrana sığdırılır.
  - `tools.js`: araçlar. `SelectController` araç seçili değilken bağlantı, form alanı, yorum seçme ve
    uzun basarak metin seçmeyi yönetir.
  - `editor.js`: yerinde metin düzenleme. Karakter başına biçim taşınır; biçim uygulanırken model
    yeniden kurulur.
  - `docview.js` (belge ekranı, otomatik kayıt), `home.js`, `pages.js`, `convert.js`, `extras.js`,
    `signature.js`, `search.js`, `forms.js`, `ocr.js`, `share.js`, `store.js` (IndexedDB), `ui.js`.
- **Belge tarama (`web/js/scan`):** Zeko Tara'dan taşındı; PDF motorundan bağımsız, düz JavaScript.
  - `core/`: DOM kullanmaz, Node'da test edilir. İçinde `detect.js` (köşe algılama: kenar haritası + kutup duyarlı
    Hough + dörtgen puanlama), `geometry.js`, `imageops.js` (perspektif düzeltme, alan ortalamalı küçültme),
    `filters.js` (kağıt arka planı tahmini ve görünümler), `session.js` ve `pdf.js` var. `pdf.js` JPEG'leri
    yeniden sıkıştırmadan gömen küçük PDF yazıcıdır.
  - `scan-engine.js` + `worker.js`: modül Web Worker'ı. Tarama ekranı açılınca başlar, kapanınca durdurulur.
    Worker açılmazsa aynı kod ana iş parçacığında çalışır.
  - `scanner.js`: ekranlar ve akış. Kırp → Görünüm → Sayfalar → PDF.
    - Yeni PDF `app.openNewPdf` ile açılır.
    - Belgeye ekleme `pages_insert_file` ile yapılır.
    - Sayfa boyutu Otomatik ya da A4 olabilir. Otomatik'te uzun kenar A4 boyundadır.
  - `drafts.js`: taslak sayfalar ayrı IndexedDB'de (`zeko-pdf-tarama`) tutulur. Taslaklar `yeni` ve `ekle`'dir.
    Kaynak fotoğraf yeniden kırpma için saklanır. PDF oluşunca taslak silinir.
  - `crop-view.js` (tutamaçlar, büyüteç, geçerlilik), `reorder.js` (basılı tutup sıralama), `image-io.js`.
  - Tercihler `store` ayarlarındadır: `scanFilter`, `scanStrength`, `scanPageSize`.
  - **Sihirli yoğunluğu (2026-12-23):** Kullanıcıya göre varsayılan 60, 100'ün olması gereken kadar sertti.
    Renkli damga lacivert-siyaha, gri zeminler beyaza dönüyordu. Ölçek yumuşatıldı: yeni 100 = eski 60, yeni
    varsayılan 50 = eski 30.
  - Algoritma ayrıntıları ve ayar noktaları Zeko Tara'nın `GELISTIRME.md`'sindedir (§5).
- **OCR:** PyMuPDF'in tarayıcı derlemesinde Tesseract yok ("No OCR support in this build"). Yerine
  tesseract.js 7 (simd-lstm çekirdeği) ve masaüstüyle aynı tessdata (gzip) kullanılır.
  - Sayfa resmi motorda çizilir, tanınır.
  - Sonuç `api.ocr_apply_page` ile görünmez metin (Tr 3) olarak yazılır: kelime başına konum, satır
    taban çizgisi, kelime+boşluk genişliğine göre yatay ölçek.
  - Tüm sayfalar tek geri alma adımıdır (`_Tx`).
- **Yazı tipleri:** Arial/Times/Courier yerine Liberation, Calibri yerine Carlito, Cambria yerine Caladea
  kullanılır (OFL). Masaüstü `fonts.ALIASES` bunları zaten eşliyor.
  - Açılışta fontTools taraması yapılmaz; derlemede üretilen `fonts/index.json` kullanılır.
  - Dosyalar ilk metin yazan işlemde yüklenir (`engine-worker.js` `NEEDS_FONTS`).
  - İlk açılıştan sonra arka planda önbelleğe alınır (`app.warmFonts`).
- **Çevrimdışı (`sw.js`):** Uygulama dosyaları sürüme bağlı önbellektedir (`zeko-app-<BUILD>`). Motor,
  tekerlekler ve yazı tipleri içerik özetine bağlı ayrı önbellektedir (`zeko-vendor-<VENDOR>`).
  - Uygulama güncellenince motor yeniden inmez.
  - Motor, sayfa service worker denetimine girdikten sonra açılır; ilk açılışta dosyalar iki kez inmez.
  - PDF→Word bileşenleri (~16 MB) ve OCR verileri ilk kullanımda iner.

## Derleme, test, yayın
```powershell
node mobil/build.mjs        # -> %LOCALAPPDATA%\ZekoPDF-dev\mobil-site (git deposu, .git korunur)
```
- Gerekenler `%LOCALAPPDATA%\ZekoPDF-dev\mobil-dev` altındadır:
  - `node_modules`: pyodide@0.29.5, tesseract.js@7.0.0, tesseract.js-core@6.1.2, @mdi/js, playwright.
  - `wheels/`.
  - `vendor/fonts-src`, `vendor/tesseract`, `vendor/tessdata`.
- Masaüstü venv'i (`ZekoPDF-dev\venv`) şunlar için kullanılır:
  - Python kodunun zip'lenmesi ve önceden derlenmesi (`.pyc`, unchecked-hash).
  - PyMuPDF tekerleğinin küçültülmesi.
  - Yazı tipi dizini ve ikonlar.
- Test (aynı klasör): `node serve.mjs` (GitHub Pages gibi `/zeko-pdf/` altında sunar) ve
  `node t_app.mjs webkit <adım>`. Adımlar:

  | Adım | Ne dener |
  |---|---|
  | basic | Ana ekran ve belge açma |
  | tools | Vurgulama, şekiller, kalem, yorum seçme, geri al |
  | edit | Metni düzenleme |
  | form | Form doldurma (Türkçe değer) |
  | search | Arama ve tümünü değiştir |
  | pages | Sayfa yöneticisi: döndür, çoğalt, sürükleyerek sırala |
  | sign | İmza, metin ekleme, karartma |
  | jobs | Excel, metin, sıkıştırma, Word |
  | ocr | Metin tanıma |
  | recent | Son dosyalardan yeniden açma, parolalı PDF |
  | gestures | Uzun basarak seçme, yorum ve resim taşıma, iki parmakla yakınlaştırma (Chromium) |
  | home | Resimlerden PDF, birleştirme, karşılaştırma |
  | ui | Menüler ve tercihler |

  Diğer test betikleri: `t_offline.mjs` (çevrimdışı açılış) ve `t_perf.mjs` (105 sayfalık PDF).
  - **Belge tarama:**
    - `t_scan.mjs [webkit|chromium]` uçtan uca dener. Kapsam: 2 fotoğraf, köşe algılama doğruluğu, köşe sürükleme
      ve büyüteç, Tümü/Otomatik, yoğunluk, görünümler, döndürme, sıralama, düzenleme, kırpmada vazgeçme,
      yeniden yüklemeden sonra taslaktan devam, A4 PDF, Sayfalar > Ekle > Belge tara.
    - `t_scan_offline.mjs` çevrimdışı taramayı dener.
    - Çekirdek testi: `node mobil/tests/scan/run.mjs <çıktı-klasörü>`. 40 sentetik fotoğrafta algılama yapar,
      filtre çıktılarını PNG olarak yazar. Başarı 37/40'tır; Zeko Tara'yla aynıdır.
  Ekran görüntüleri `SHOTS` klasörüne yazılır. Playwright tarayıcıları
  `PLAYWRIGHT_BROWSERS_PATH=%LOCALAPPDATA%\ZekoPDF-dev\ms-playwright`.
- Yayın: `mobil-site` içinde `git add -A; git commit; git push`. GitHub Pages `main` dalının kökünden
  yayınlar (`.nojekyll` var).

## Bilinen tuzaklar (deneyle doğrulandı)
- **PyMuPDF 1.28.2 form alanı hatası:** Otomatik boyutlu alanda Latin-1 dışı metin (ğ, ş, İ) 0 puntoyla ve
  alanın dışına yazılıyor. `api.field_set` bu durumda yazı boyutunu kendisi verir; `_fix_fallback_ap`,
  tek satırlık alanın görünüm akışında taban çizgisini ve kırpma alanını düzeltir. Masaüstündeki 1.28.6'da
  bu hata yok.
- **Pyodide `toPy`:** JS `null`'u `None` değil `jsnull` yapar; işçi göndermeden önce `null`ları `undefined`
  yapar (`clean`).
- **Motor durumu:** `open_pdf` yanıtının durumu, belge ekranı abone olmadan gelir; ekran `state` çağrısıyla
  tam durumu (sayfa geometrisi dahil) yeniden ister.
- **iOS klavyesi:** Klavye yalnızca dokunma anında odaklanan alan için açılır.
  - Metin düzenleme, metin ekleme, not ve form alanında önce gizli bir alana eşzamanlı odaklanılır
    (`focusKeyboardProxy`), düzenleyici hazır olunca odak ona aktarılır.
  - Onay pencerelerindeki giriş alanlarına odak eşzamanlı verilir.
- **iOS paylaşımı:** `navigator.share` dokunmanın hemen ardından çağrılmalıdır. Uzun hazırlıktan sonra
  ayrı bir "Paylaş" düğmesi gösterilir (`offerFiles`).
- **IndexedDB:** Bazı WebKit sürümleri Blob saklamada sorun çıkarır; belge, küçük resim ve imzalar
  ArrayBuffer olarak saklanır.
- **Tutamaçlar:** Tutamaç dokunma payı nesnenin boyutuyla sınırlıdır (`nearestHandle`); küçük şeklin
  ortası taşıma yapar, boyutlandırmaz.
- **İşaretleme aracı:** Sayfa metni gelmeden sürükleme bitebilir; `up` metin sözünü bekler.
- **Tarayıcı (Zeko Tara'dan gelen kurallar):**
  - Fotoğraf `<img>` ile çözülüp kanvasa çizilir, böylece EXIF yönünü Safari uygular. `createImageBitmap`
    kullanılmaz.
  - Kanvas sınırı: uzun kenar 4096, toplam 16 MP. İşi biten kanvas `releaseCanvas` ile bırakılır.
  - Worker'a aktarılan tampon ancak ping doğrulamasından sonra gönderilir.
  - Ekranlar `visibility` ile gizlenir; kırpma görünümü gizliyken de ölçülebilmelidir.
  - Kamera/Fotoğraflar seçici, menü öğesinin `onClick`'inde dokunma anında açılır.
  - Gerçek iPhone'da bellek davranışı denenemedi; PDF motoru ve 12 MP fotoğraf aynı anda bellektedir.
- **Uzun işler:** Ayrı Pyodide örneğinde çalışır (açılışı ~2 sn). PDF→Word için numpy, OpenCV, lxml,
  python-docx ve pdf2docx yüklenir; ilk kullanımda ~16 MB.

## Lisans
PyMuPDF AGPL-3.0 olduğu için telefon sürümü AGPL-3.0 ile, kaynak kodu açık olarak yayınlanır. Depoda
Python kaynakları `py/zeko.zip` içindedir; derleme betikleri `kaynak/` klasöründedir. Bileşenler:
`LICENSES/README.txt`.
