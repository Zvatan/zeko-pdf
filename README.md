# Zeko PDF — telefon sürümü

Zeko PDF masaüstü uygulamasının iPhone'da (Safari'den **Ana Ekrana Ekle** ile) uygulama gibi
kullanılan sürümü.

**Uygulama:** https://zvatan.github.io/zeko-pdf/

## iPhone'a kurma
1. Yukarıdaki adresi **Safari**'de açın.
2. Alttaki **Paylaş** düğmesine dokunun, **Ana Ekrana Ekle**'yi seçin.
3. Ana ekrandaki **Zeko PDF** simgesinden açın. İlk açılışta PDF motoru indirilir (yaklaşık 42 MB, bir kez;
   Wi-Fi önerilir). Sonra internetsiz çalışır.

## Gizlilik
PDF'ler telefonda işlenir ve yalnızca telefonda saklanır; hiçbir dosya bir sunucuya gönderilmez.

## Neler var
Görüntüleme, arama, bul ve değiştir, mevcut metni düzenleme, metin/resim/imza ekleme, yorumlar
(vurgu, altını/üstünü çizme, not, kalem, şekiller), form doldurma, karartma, kırpma, sayfa işlemleri
(döndür, sil, sırala, çoğalt, ayır, böl, birleştir, ekle), sayfa numarası, filigran, parola ve güvenlik,
PDF'ten Word / Excel / resim / metin, resimlerden PDF, metin tanıma (OCR), sıkıştırma, PDF karşılaştırma,
belge tarama: kamerayla ya da fotoğraftan; otomatik köşe bulma, perspektif düzeltme, Sihirli, Renkli, Gri ve
Siyah-beyaz görünümler.

## Teknik
Masaüstü Zeko PDF'in Python çekirdeği (`zekopdf/core`) tarayıcıda Pyodide + PyMuPDF (WebAssembly)
üzerinde çalışır; arayüz bu depodaki HTML/JS/CSS'tir. Belge tarayıcının görüntü işlemesi düz JavaScript'tir
(`js/scan`) ve ayrı bir Web Worker'da çalışır. Python kaynakları `py/zeko.zip` içindedir,
derleme betikleri `kaynak/` klasöründedir.

## Lisans
MuPDF/PyMuPDF'in lisansı nedeniyle uygulama **GNU AGPL-3.0** koşullarıyla dağıtılır (`LICENSE`).
Kullanılan bileşenler ve lisansları: `LICENSES/README.txt`.
