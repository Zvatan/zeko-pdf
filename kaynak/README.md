# Zeko PDF – Telefon Sürümü (Geliştirici Notları)

iPhone'da Safari'den **Ana Ekrana Ekle** ile uygulama gibi kullanılan sürüm (PWA). Sürüm **1.0.0**
(22.12.2026). Kullanıcı kılavuzu: `KULLANIM.md`. Yayın: https://zvatan.github.io/zeko-pdf/
(depo: https://github.com/Zvatan/zeko-pdf).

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
- **Uzun işler:** Ayrı Pyodide örneğinde çalışır (açılışı ~2 sn). PDF→Word için numpy, OpenCV, lxml,
  python-docx ve pdf2docx yüklenir; ilk kullanımda ~16 MB.

## Lisans
PyMuPDF AGPL-3.0 olduğu için telefon sürümü AGPL-3.0 ile, kaynak kodu açık olarak yayınlanır. Depoda
Python kaynakları `py/zeko.zip` içindedir; derleme betikleri `kaynak/` klasöründedir. Bileşenler:
`LICENSES/README.txt`.
