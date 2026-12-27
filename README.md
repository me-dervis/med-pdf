# MED-PDF

Windows, macOS ve Linux için, çökmeye dayanıklı PDF uygulaması. Electron, TypeScript ve PDFium (WebAssembly) kullanır.

## Geliştirme

```
npm install
npm run dev        # uygulamayı açar
npm run build      # uçtan uca testlerden önce gerekir
npm test           # motor ve uygulama testleri
npm run dist       # bu işletim sistemi için kurulum dosyası (dist/)
```

Kurulum görselleri ve simge: `npx electron scripts/make-assets.cjs`

## Yapı

- `src/engine`: PDFium. Her belge kendi sürecinde çalışır; süreç çökerse son durumdan yeniden kurulur.
- `src/signer`: e-imza. Her işlem için ayrı süreç açılır ve kapanır; kart sürücüsü çökerse uygulama etkilenmez. PIN ve parolalar saklanmaz.
- `src/main`: dosyalar, kayıt, kurtarma, yazdırma, güncelleme.
- `src/renderer`: arayüz. Dosyalara doğrudan erişemez, `src/preload` köprüsünü kullanır.

Kayıt kuralı: imzalı belgeler artımlı kaydedilir (özgün baytlar korunur). Diğerleri tam kaydedilir, böylece silinen içerik dosyada kalmaz.

## Görünüm ve tercihler

- Menü düğmesi: `src/renderer/AppMenu.tsx`. Windows'ta yerel menü görünmez ama kısayolları çalışır (`src/main/index.ts`); yeni komut iki yere de eklenir.
- Sayfa düzenleri (tek, iki, kapaklı iki sayfa) ve tam ekran aynı görüntüleyicidedir: `src/renderer/Viewer.tsx`.
- Tercihler, son dosyalar ve son oturum kullanıcı klasöründeki `tercihler.json` dosyasındadır (`src/main/settings.ts`). Tema ve araç çubuğunun yeri arayüzün kendi deposundadır.
- Son dosyalar kapatılınca liste diskten de silinir. Notlardaki ad varsayılan olarak boştur ve belgeye yazılmaz.

Paketlenmiş kopyayı denemek için: `MEDPDF_APP=dist/win-unpacked/resources/app.asar npm test`

## Notlar ve formlar

- Şekillerin yolu `src/shared/shapes.ts` içindedir; ekrandaki önizleme ile belgeye yazılan görünüm aynı yerden çizilir.
- Form işaretleri (çarpı, onay, nokta, daire) dosyada damga türündendir. Metin değiştirme, birbirine bağlı bir üst çizgi ile bir ekleme işaretidir. Silgi yalnızca serbest çizimlere işler.
- Araç çubuğu (`src/renderer/QuickBar.tsx`) sayfanın yanında durur; yeri ve gizli olup olmadığı bilgisayarda hatırlanır.
- PDF Düzenle: sayfadaki yazılar ve resimler kutulara ayrılır, yerinde değiştirilir. Kutular ve yazma `src/engine/blocks.ts`, yazı tipleri `src/engine/families.ts` ve `subset.ts`, metin modeli `src/shared/edit-model.ts`, ekran `src/renderer/Editing.tsx` ve `EditPanel.tsx`.
- Taranmış sayfa düzenlenebilir yazıya çevrilir: tanıma ve ölçme `src/worker/scan-edit.ts`, görüntüden silme ve yazma `blocks.ts` içindeki `lift`.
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

1. `package.json` içindeki `version` değerini artır ve gönder.
2. Aynı numarayla etiket gönder: `git tag v0.10.0`, ardından `git push origin v0.10.0`.
3. GitHub Actions üç platformu derleyip taslak sürüm oluşturur. Notları yazıp yayımla.

Kurulu uygulamalar açılışta ve 6 saatte bir denetler, yeni sürümü indirir ve kurmayı önerir. Depo herkese açık olmalıdır. Güncelleme kaynağı derleme sırasında `GITHUB_REPOSITORY=sahip/depo` değişkeninden alınır; bu değişken olmadan derlenen kopya kendini güncelleyemez.

İmzalama: macOS'ta kendiliğinden kurulum için Apple Developer sertifikası şarttır. Sertifikasız sürüm yeni kurulum dosyasını indirir, SHA-512 özetini denetler ve açar; simgeyi Uygulamalar klasörüne kullanıcı sürükler. Windows'ta sertifika yoksa SmartScreen ilk kurulumda uyarı gösterir.

## Lisans

[MIT](LICENSE). Arimo yazı tipi SIL Open Font License ile gelir: `src/engine/fonts/OFL.txt`. Paketlerin kendi lisansları geçerlidir.
