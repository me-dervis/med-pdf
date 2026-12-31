# MED-PDF

Windows, macOS ve Linux için, çökmeye dayanıklı PDF uygulaması. Arkası Rust, penceresi Tauri 2 (işletim sisteminin kendi web görünümü), arayüzü React; PDF motoru PDFium, yazı tanıma Tesseract.

## Geliştirme

Rust 1.101 ve Node 24 gerekir. Windows ve Linux'ta C/C++ derleyicisi olarak Zig 0.17.1 kullanılır (`uyg/betik/zig-baglayici.mjs`). Adımların tamamı `.github/workflows/surum.yml` içindedir.

```
npm ci
yerel/kur.sh win32-x64         # PDFium, Leptonica ve Tesseract (platform adıyla)
node uyg/betik/paket.mjs       # derler ve kurulum dosyasını dist/ içine koyar
node uyg/betik/testler.mjs     # paketteki motorla pencere testleri
```

`MEDPDF_AD=MED-PDF-RUST` asıl uygulamanın yanına ayrı kurulan, kendini güncellemeyen bir deneme uygulaması paketler.

## Yapı

- `uyg/motor`: PDFium. Her belge kendi sürecinde çalışır; süreç çökerse son durumdan yeniden kurulur. E-imza da ayrı süreçte yapılır; PIN ve parolalar saklanmaz.
- `uyg/cekirdek`: araçlar, dosyalar, kayıt, kurtarma, güncelleme.
- `uyg/pencere`: Tauri penceresi, yazdırma, sistem menüsü.
- `pas`: tarama ve yazı tanıma hattı.
- `src/renderer`, `src/shared`: arayüz. Dosyalara doğrudan erişemez.
- `src/engine`, `src/worker`, `src/main`, `src/signer`: 0.21.6 ve öncesinin TypeScript kodu. Uygulamaya girmez, testler sonuçları onunla karşılaştırır. Aşağıdaki bölümlerde bu yollarla anılan kuralların Rust karşılığı `uyg` altındadır.

Kayıt kuralı: imzalı belgeler artımlı kaydedilir (özgün baytlar korunur). Diğerleri tam kaydedilir, böylece silinen içerik dosyada kalmaz.

## Görünüm ve tercihler

- Menü düğmesi: `src/renderer/AppMenu.tsx`. Windows'ta yerel menü görünmez ama kısayolları çalışır (`src/main/index.ts`); yeni komut iki yere de eklenir.
- Sayfa düzenleri (tek, iki, kapaklı iki sayfa) ve tam ekran aynı görüntüleyicidedir: `src/renderer/Viewer.tsx`.
- Tercihler, son dosyalar ve son oturum kullanıcı klasöründeki `tercihler.json` dosyasındadır (`src/main/settings.ts`). Tema ve araç çubuğunun yeri arayüzün kendi deposundadır.
- Son dosyalar kapatılınca liste diskten de silinir. Notlardaki ad varsayılan olarak boştur ve belgeye yazılmaz.

## Notlar ve formlar

- Şekillerin yolu `src/shared/shapes.ts` içindedir; ekrandaki önizleme ile belgeye yazılan görünüm aynı yerden çizilir.
- Form işaretleri (çarpı, onay, nokta, daire) dosyada damga türündendir. Metin değiştirme, birbirine bağlı bir üst çizgi ile bir ekleme işaretidir. Silgi yalnızca serbest çizimlere işler.
- Araç çubuğu (`src/renderer/QuickBar.tsx`) sayfanın yanında durur; yeri ve gizli olup olmadığı bilgisayarda hatırlanır.
- PDF Düzenle: sayfadaki yazılar ve resimler kutulara ayrılır, yerinde değiştirilir. Kutular ve yazma `src/engine/blocks.ts`, yazı tipleri `src/engine/families.ts` ve `subset.ts`, metin modeli `src/shared/edit-model.ts`, ekran `src/renderer/Editing.tsx` ve `EditPanel.tsx`.
- Taranmış sayfa düzenlenebilir yazıya çevrilir: tanıma ve ölçme `pas/src`, görüntüden silme ve yazma `blocks.ts` içindeki `lift`.
- Notlar (vurgu, altı/üstü çizili, çizim, şekil, yapışkan not, metin, damga) standart PDF ek açıklamalarıdır; başka okuyucularda da görünür ve düzenlenir. Kod: `src/engine/annotations.ts`, `src/renderer/Marks.tsx`.
- PDFium'un kendi yazı tipinde ğ, ş, ı, İ yoktur ve bunları sessizce atlar. Bu yüzden yazılı görünümler (`src/engine/appearance.ts`) Arimo ile çizilir ve kullanılan harfler belgeye gömülür. Yazı tipinin lisansı `src/engine/fonts/OFL.txt`.
- Form alanları: metin, onay kutusu, seçenek, açılır liste, liste. Belgedeki JavaScript çalıştırılmaz; kendiliğinden hesaplanan alan varsa kullanıcı uyarılır. XFA formları çizilmez, yalnızca içlerindeki veri XML olarak kaydedilebilir.

## Araçlar

- Her araç `src/shared/tools.ts` içinde tanımlanır, işi `src/main/tools/` altındadır. Ağır işler her çağrıda ayrı bir süreçte çalışır (`src/worker/`).
- Yazı tanıma (Tesseract, Türkçe ve İngilizce) bilgisayarda yapılır, dosya dışarı gönderilmez.
- Toplu işlemde özgün dosyalar değişmez. Saklanan adımlara parola yazılmaz.
- PDF/A çevirisi ve ön denetim temel kuralları denetler, resmî bir doğrulayıcı değildir. Gömülmemiş yazı tipi ya da CMYK renk olan sayfalar görüntüye çevrilir, yazıları görünmez katman olarak kalır.
- Baskı önizlemedeki mürekkepler yaklaşıktır, matbaanın renk profili kullanılmaz.
- Desteklenmeyenler: 3B içerik çizimi, XFA formu çizimi, JavaScript çalıştırma, sertifikayla şifrelenmiş belgeler.

## E-imza

- PAdES (`ETSI.CAdES.detached`), SHA-256, RSA ve ECDSA. Zaman damgası (RFC 3161) isteğe bağlıdır; sunucuya yalnızca imzanın özeti gider.
- Sertifika kaynağı: PKCS#11 kart/token ya da `.pfx`/`.p12`. Sürücü listesi `src/signer/pkcs11.ts` içindeki `knownLibraries`.
- Doğrulama bütünlüğü, sertifika tarihini, işletim sisteminin ya da uygulamanın tanıdığı köklere zinciri, iptal durumunu (OCSP, olmazsa CRL) ve imzadan sonra eklenenlerin türünü denetler.
- Türkiye'deki e-imza kurumlarının ve mali mührün kökleri `src/signer/turk-kokleri.json` içindedir ve yalnızca uygulamada geçerlidir; işletim sistemine kök eklenmez. Kaynak: Kamu SM'nin kök deposu (`http://depo.kamusm.gov.tr/depo/SertifikaDeposu.xml`). Depo şifresiz yayımlandığı için her parmak izi ikinci bir kaynakla karşılaştırılmadan eklenmez (`teyit` alanı). Alt kökler güven vermez, yalnızca zinciri tamamlar.
- Kurumlar birkaç yılda bir kök yeniler. Yeni sürüm çıkarmadan önce depoyu ve [BTK listesini](https://www.btk.gov.tr/elektronik-sertifika-hizmet-saglayicilari) kontrol et; yeni bir kök eklenmezse o kurumun yeni imzaları "tanınmıyor" görünür.
- Belge açılınca iptal durumu yalnızca tanınan köke bağlı kurumlara sorulur. Diğerlerinde kullanıcı ister; böylece hazırlanmış bir PDF, açıldığında gizlice bir adrese bağlanamaz.
- İmza atarken sertifikanın iptali sorulur: iptal edilmişse imza atılmaz, kuruma ulaşılamazsa atılır. Zaman damgası varsa sertifikalar ve iptal kanıtları belgeye eklenir (PAdES B-LT). Belge zaman damgası (B-LTA) atılmaz, başkalarınınki okunur.
- Parolalı belgeler imzalanamaz.
- Testlerdeki sertifikalar sahtedir: `tests/sahte-sertifika/uret.py`.

## Sürüm yayımlama

1. Sürümü `uyg/pencere/tauri.conf.json`, `uyg/*/Cargo.toml` ve `package.json` içinde artır ve gönder.
2. Aynı numarayla etiket gönder: `git tag v0.22.1`, ardından `git push origin v0.22.1`.
3. GitHub Actions dört platformu derler ve sınar. Hepsi geçerse taslak sürüm oluşur; notları yazıp yayımla. `deneme/` ile başlayan dallar aynı işi yayımlamadan yapar.

Kurulu uygulamalar açılışta ve 6 saatte bir denetler, yeni sürümü indirir. **Şimdi güncelle** denince kurulum menüsü çıkmadan yenilenir ve yeniden açılır (Windows: `build/guncelleme.nsh`, Mac ve Linux: `uyg/cekirdek/src/guncelle.rs`). Güncelleme kaynağı derleme sırasında `GITHUB_REPOSITORY=sahip/depo` değişkeninden alınır.

Paketlerde yayımcı imzası yoktur. Windows'ta SmartScreen, Mac'te Gatekeeper ilk kurulumda uyarı gösterir. İnen güncellemenin SHA-512 özeti denetlenir.

## Lisans

[MIT](LICENSE). Arimo yazı tipi SIL Open Font License ile gelir: `src/engine/fonts/OFL.txt`. Öteki parçaların lisansları pakette `lisans/` klasöründedir.
