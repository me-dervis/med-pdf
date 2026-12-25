/** Araçların tanımı. Pencere bu listeden çizilir (renderer/Tools.tsx), işi main/tools yapar. */
import type { DocState, OpenResult, Rect } from './types'

export type Value = string | number | boolean | string[]
export type Values = Record<string, Value>
export interface FieldSpec {
  key: string
  label: string
  /** pages: "1-3, 7" biçimi, boşsa hepsi. files: ana sürecin seçtirdiği dosyalar. */
  kind: 'text' | 'area' | 'number' | 'select' | 'check' | 'color' | 'password' | 'pages' | 'files'
  value?: Value
  options?: [string, string][]
  min?: number
  max?: number
  hint?: string
  required?: boolean
  /** Yalnızca başka bir alan bu değerlerden birini taşıyorsa görünür. */
  when?: [string, ...Value[]]
  /** files için uzantılar; tek dosya için `one`. */
  types?: string[]
  one?: boolean
}
export interface ToolSpec {
  id: string
  name: string
  group: Group
  hint: string
  action: string
  fields?: FieldSpec[]
  /** Önce sayfada bir alan çizdirir; metin o sırada gösterilir. */
  pick?: string
  /** Alan çizmek yerine tıklamak da yeter; o zaman `rect` tek noktadır. */
  point?: boolean
  /** Açık belge olmadan da çalışır. */
  free?: boolean
  /** Geri alınsa da eski kopyalarda kalan bir sonucu vardır; pencerede uyarı gösterilir. */
  warn?: string
  /** Birden çok dosyaya sırayla uygulanabilir. */
  batch?: boolean
  /** Doluysa aracı pencere yapar: çalıştırılacak komutun adı. */
  local?: string
}
export const GROUPS = ['Sayfalar', 'İçerik ekleme', 'Koruma', 'Dosya', 'Dönüştürme', 'Tarama', 'Okuma', 'Yorumlar', 'Düzenleme ve form', 'Ölçme', 'Karşılaştırma ve toplu işlem', 'Baskı ve standartlar'] as const
export type Group = typeof GROUPS[number]
export interface Report { title: string; lines: { text: string; page?: number; /** Sonuç başka bir dosyadaysa yolu ve adı. */ file?: string; name?: string; state?: 'ok' | 'bad' | 'info' }[]; text?: string }
export interface ToolResult { state?: DocState; open?: OpenResult[]; message?: string; report?: Report }
export interface ToolCall { values: Values; page: number; rect?: Rect }

const pages: FieldSpec = { key: 'pages', label: 'Sayfalar', kind: 'pages', hint: 'Örnek: 1-3, 7. Boşsa hepsi.' }
const PLACES: [string, string][] = [['tl', 'Sol üst'], ['tc', 'Üst orta'], ['tr', 'Sağ üst'], ['bl', 'Sol alt'], ['bc', 'Alt orta'], ['br', 'Sağ alt']]
export const IMAGES = ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'tif', 'tiff']

export const TOOLS: ToolSpec[] = [
  { id: 'blank', name: 'Boş sayfa ekle', group: 'Sayfalar', hint: 'Bulunduğun sayfadan önce ya da sonra', action: 'Ekle', fields: [
    { key: 'where', label: 'Yeri', kind: 'select', value: 'after', options: [['after', 'Bu sayfadan sonra'], ['before', 'Bu sayfadan önce'], ['end', 'Belgenin sonuna']] },
    { key: 'size', label: 'Boyut', kind: 'select', value: 'same', options: [['same', 'Bu sayfayla aynı'], ['a4', 'A4 dikey'], ['a4y', 'A4 yatay'], ['a3', 'A3 dikey'], ['letter', 'Letter']] },
    { key: 'count', label: 'Kaç sayfa', kind: 'number', value: 1, min: 1, max: 500 }] },
  { id: 'extract', name: 'Sayfaları ayır', group: 'Sayfalar', hint: 'Seçilen sayfalardan yeni belge oluşturur', action: 'Ayır', fields: [
    { ...pages, required: true, hint: 'Örnek: 1-3, 7' }, { key: 'remove', label: 'Ayrılan sayfaları bu belgeden sil', kind: 'check', value: false }] },
  { id: 'split', name: 'Belgeyi böl', group: 'Sayfalar', hint: 'Birden çok dosyaya ayırır', action: 'Klasör seç ve böl', fields: [
    { key: 'by', label: 'Bölme ölçüsü', kind: 'select', value: 'count', options: [['count', 'Sayfa sayısına göre'], ['outline', 'Ana yer imlerine göre'], ['size', 'Dosya boyutuna göre'], ['blank', 'Boş ayırıcı sayfalara göre']] },
    { key: 'count', label: 'Her dosyada kaç sayfa', kind: 'number', value: 10, min: 1, max: 100000, when: ['by', 'count'] },
    { key: 'mb', label: 'En fazla kaç MB', kind: 'number', value: 10, min: 1, max: 2000, when: ['by', 'size'] }] },
  { id: 'merge', name: 'Dosyaları birleştir', group: 'Sayfalar', hint: 'PDF ve resimleri tek belgede toplar', action: 'Birleştir', free: true, fields: [
    { key: 'files', label: 'Dosyalar', kind: 'files', types: ['pdf', ...IMAGES], required: true, hint: 'Sıra, listedeki sıradır.' },
    { key: 'marks', label: 'Her dosya için yer imi ekle', kind: 'check', value: true }] },
  { id: 'cropRect', name: 'Alanı kırp', group: 'Sayfalar', hint: 'Çizdiğin alanın dışını gizler', action: 'Kırp', pick: 'Sayfada kalacak alanı çiz', fields: [
    { key: 'which', label: 'Uygulanacak sayfalar', kind: 'select', value: 'this', options: [['this', 'Yalnızca bu sayfa'], ['all', 'Bütün sayfalar']] }],
    warn: 'Kırpılan yer gizlenir ama dosyada kalır. Bir bilgiyi yok etmek için “Kalıcı karart” aracını kullan.' },
  { id: 'cropMargins', name: 'Kenar boşluklarını kırp', group: 'Sayfalar', hint: 'Ölçü vererek kırpar ya da kırpmayı kaldırır', action: 'Uygula', batch: true, fields: [
    pages, { key: 'reset', label: 'Kırpmayı kaldır', kind: 'check', value: false },
    ...(['top:Üst', 'right:Sağ', 'bottom:Alt', 'left:Sol'].map((s) => s.split(':')).map(([key, n]): FieldSpec => ({ key, label: `${n} (mm)`, kind: 'number', value: 10, min: 0, max: 1000, when: ['reset', false] })))] },
  { id: 'nup', name: 'Yaprağa birden çok sayfa', group: 'Sayfalar', hint: 'Yeni belgede 2, 4, 6 ya da 9 sayfa yan yana', action: 'Oluştur', fields: [
    { key: 'grid', label: 'Düzen', kind: 'select', value: '2x1', options: [['2x1', '2 sayfa'], ['2x2', '4 sayfa'], ['3x2', '6 sayfa'], ['3x3', '9 sayfa']] }] },
  { id: 'resize', name: 'Sayfa boyutunu değiştir', group: 'Sayfalar', hint: 'İçeriği A4, A3 gibi bir kâğıda sığdırır', action: 'Değiştir', batch: true, fields: [
    { key: 'paper', label: 'Kâğıt', kind: 'select', value: 'a4', options: [['a4', 'A4'], ['a3', 'A3'], ['a5', 'A5'], ['letter', 'Letter'], ['legal', 'Legal']] },
    { key: 'margin', label: 'Kenar boşluğu (mm)', kind: 'number', value: 0, min: 0, max: 60 }, pages] },
  { id: 'dropBlank', name: 'Boş sayfaları sil', group: 'Sayfalar', hint: 'Taramada araya giren boş sayfaları bulur', action: 'Bul ve sil', batch: true, fields: [
    { key: 'level', label: 'Neler boş sayılsın', kind: 'select', value: 'loose', options: [['loose', 'Toz ve leke olanlar da'], ['strict', 'Yalnızca bütünüyle boş olanlar']] }] },
  { id: 'onePage', name: 'Tek uzun sayfa yap', group: 'Sayfalar', hint: 'Bütün sayfaları alt alta birleştirir', action: 'Oluştur', fields: [
    { key: 'gap', label: 'Sayfaların arası (mm)', kind: 'number', value: 0, min: 0, max: 50 }] },
  { id: 'booklet', name: 'Kitapçık yap', group: 'Sayfalar', hint: 'Katlanıp zımbalanacak baskı düzeni', action: 'Oluştur', fields: [
    { key: 'paper', label: 'Basılacak kâğıt', kind: 'select', value: 'a4', options: [['a4', 'A4 (kitapçık A5 olur)'], ['a3', 'A3 (kitapçık A4 olur)']] }] },
  { id: 'overlayPdf', name: 'Üstüne belge koy', group: 'İçerik ekleme', hint: 'Antetli kâğıt ya da şablon PDF’si', action: 'Ekle', batch: true, fields: [
    { key: 'files', label: 'PDF', kind: 'files', types: ['pdf'], one: true, required: true, hint: 'Sayfası azsa son sayfası tekrar eder.' }, { key: 'under', label: 'Sayfa içeriğinin altına koy', kind: 'check', value: true }, pages] },
  { id: 'recolor', name: 'Renkleri değiştir', group: 'İçerik ekleme', hint: 'Gri, negatif, gece ya da yüksek karşıtlık', action: 'Uygula', batch: true, fields: [
    { key: 'look', label: 'Görünüm', kind: 'select', value: 'gray', options: [['gray', 'Gri'], ['invert', 'Negatif'], ['night', 'Koyu zemin, açık yazı'], ['contrast', 'Siyah zemin, sarı yazı'], ['paper', 'Sarımsı kâğıt']] }, pages] },
  { id: 'dropNotes', name: 'Bütün notları sil', group: 'Yorumlar', hint: 'Vurgu, çizim, damga ve yorumlar', action: 'Sil', batch: true, warn: 'Form alanları ve bağlantılar kalır.' },
  { id: 'dropSignatures', name: 'İmzaları kaldır', group: 'Koruma', hint: 'E-imzaları ve imza alanlarını siler', action: 'Kaldır', batch: true, warn: 'Belgenin imzalı olduğu artık kanıtlanamaz. İmzalı özgün dosyayı sakla.' },
  { id: 'dropImages', name: 'Bütün resimleri sil', group: 'Düzenleme ve form', hint: 'Yalnızca yazıyı bırakır, dosya küçülür', action: 'Sil', batch: true, warn: 'Taranmış belgede sayfanın kendisi resimdir; sayfalar boş kalır.' },
  { id: 'unlockForm', name: 'Form kilidini aç', group: 'Düzenleme ve form', hint: 'Salt okunur alanları doldurulabilir yapar', action: 'Aç', batch: true, warn: 'Alanları kilitleyen kişinin izni olduğundan emin ol.' },
  { id: 'fullInfo', name: 'Bütün bilgileri göster', group: 'Dosya', hint: 'Yazı tipleri, ölçüler, renkler, içindekiler', action: '' },
  { id: 'repair', name: 'Bozuk dosyayı onar', group: 'Dosya', hint: 'Açılmayan PDF’yi yeniden kurmayı dener', action: 'Onar', free: true, fields: [
    { key: 'files', label: 'Dosyalar', kind: 'files', types: ['pdf'], required: true }] },
  { id: 'autoName', name: 'İçeriğe göre ad ver', group: 'Dosya', hint: 'Başlığı ad olarak önerip kopya kaydeder', action: '' },
  { id: 'splitPhotos', name: 'Taranmış fotoğrafları ayır', group: 'Tarama', hint: 'Tek taramadaki fotoğrafları ayrı ayrı kaydeder', action: 'Bul', fields: [pages] },

  { id: 'headfoot', name: 'Üstbilgi ve altbilgi', group: 'İçerik ekleme', hint: 'Sayfa numarası, tarih, dosya adı', action: 'Ekle', batch: true, fields: [
    { key: 'text', label: 'Yazı', kind: 'text', value: '{sayfa} / {toplam}', required: true, hint: '{sayfa}, {toplam}, {tarih} ve {dosya} kendiliğinden dolar.' },
    { key: 'place', label: 'Yeri', kind: 'select', value: 'bc', options: PLACES }, { key: 'start', label: 'İlk sayfa numarası', kind: 'number', value: 1, min: 0, max: 1000000 },
    { key: 'size', label: 'Yazı boyu', kind: 'number', value: 10, min: 4, max: 72 }, { key: 'margin', label: 'Kenardan uzaklık (mm)', kind: 'number', value: 10, min: 0, max: 100 },
    { key: 'color', label: 'Renk', kind: 'color', value: '#222222' }, pages] },
  { id: 'bates', name: 'Bates numarası', group: 'İçerik ekleme', hint: 'Dava ve arşiv dosyaları için sıra numarası', action: 'Numarala', batch: true, fields: [
    { key: 'prefix', label: 'Ön ek', kind: 'text', value: '' }, { key: 'start', label: 'Başlangıç', kind: 'number', value: 1, min: 0, max: 999999999 },
    { key: 'digits', label: 'Basamak sayısı', kind: 'number', value: 6, min: 1, max: 15 }, { key: 'suffix', label: 'Son ek', kind: 'text', value: '' },
    { key: 'place', label: 'Yeri', kind: 'select', value: 'br', options: PLACES }, { key: 'size', label: 'Yazı boyu', kind: 'number', value: 10, min: 4, max: 72 }, pages] },
  { id: 'watermark', name: 'Filigran', group: 'İçerik ekleme', hint: 'Sayfaların üstüne ya da altına yazı veya resim', action: 'Ekle', batch: true, fields: [
    { key: 'kind', label: 'Tür', kind: 'select', value: 'text', options: [['text', 'Yazı'], ['image', 'Resim']] },
    { key: 'text', label: 'Yazı', kind: 'text', value: 'TASLAK', when: ['kind', 'text'] }, { key: 'color', label: 'Renk', kind: 'color', value: '#b3261e', when: ['kind', 'text'] },
    { key: 'files', label: 'Resim', kind: 'files', types: IMAGES, one: true, when: ['kind', 'image'] },
    { key: 'opacity', label: 'Görünürlük (yüzde)', kind: 'number', value: 25, min: 5, max: 100 }, { key: 'angle', label: 'Açı (derece)', kind: 'number', value: 45, min: -180, max: 180 },
    { key: 'scale', label: 'Genişlik (sayfanın yüzdesi)', kind: 'number', value: 70, min: 5, max: 150 },
    { key: 'under', label: 'Sayfa içeriğinin altına koy', kind: 'check', value: false }, pages] },
  { id: 'background', name: 'Arka plan', group: 'İçerik ekleme', hint: 'Renk ya da resim', action: 'Ekle', batch: true, fields: [
    { key: 'kind', label: 'Tür', kind: 'select', value: 'color', options: [['color', 'Renk'], ['image', 'Resim']] }, { key: 'color', label: 'Renk', kind: 'color', value: '#fff8e1', when: ['kind', 'color'] },
    { key: 'files', label: 'Resim', kind: 'files', types: IMAGES, one: true, when: ['kind', 'image'] }, pages] },
  { id: 'removeDecor', name: 'Eklenenleri kaldır', group: 'İçerik ekleme', hint: 'MED-PDF ile eklenmiş altbilgi, filigran, arka plan', action: 'Kaldır', batch: true, fields: [
    { key: 'what', label: 'Kaldırılacak', kind: 'select', value: 'headfoot', options: [['headfoot', 'Üstbilgi ve altbilgi'], ['bates', 'Bates numarası'], ['watermark', 'Filigran'], ['background', 'Arka plan'], ['renk', 'Renk değişikliği'], ['belge', 'Üst üste konan belge']] }, pages] },
  { id: 'image', name: 'Resim ekle', group: 'İçerik ekleme', hint: 'Sayfada çizdiğin yere', action: 'Ekle', pick: 'Resmin yerini çiz', fields: [
    { key: 'files', label: 'Resim', kind: 'files', types: IMAGES, one: true, required: true }] },
  { id: 'link', name: 'Bağlantı ekle', group: 'İçerik ekleme', hint: 'İnternet adresine ya da bir sayfaya', action: 'Ekle', pick: 'Tıklanacak alanı çiz', fields: [
    { key: 'kind', label: 'Hedef', kind: 'select', value: 'uri', options: [['uri', 'İnternet adresi'], ['page', 'Bu belgede bir sayfa']] },
    { key: 'uri', label: 'Adres', kind: 'text', value: 'https://', when: ['kind', 'uri'] }, { key: 'target', label: 'Sayfa', kind: 'number', value: 1, min: 1, max: 1000000, when: ['kind', 'page'] }] },
  { id: 'autoLinks', name: 'Adresleri bağlantı yap', group: 'İçerik ekleme', hint: 'Metindeki internet adreslerini bulur', action: 'Bul ve ekle', batch: true },
  { id: 'unlink', name: 'Bağlantıları kaldır', group: 'İçerik ekleme', hint: 'Tıklanan alanları siler, yazı kalır', action: 'Kaldır', batch: true, fields: [pages] },

  { id: 'protect', name: 'Parola koy', group: 'Koruma', hint: 'Açma parolası ve izinler', action: 'Korumaya al', batch: true, fields: [
    { key: 'user', label: 'Açma parolası', kind: 'password', hint: 'Boşsa belge parolasız açılır, yalnızca izinler kısıtlanır.' },
    { key: 'owner', label: 'Yetki parolası', kind: 'password', required: true, hint: 'İzinleri değiştirmek için gerekir. Unutursan geri alınamaz.' },
    { key: 'print', label: 'Yazdırmaya izin ver', kind: 'check', value: true }, { key: 'change', label: 'Değiştirmeye izin ver', kind: 'check', value: false },
    { key: 'copy', label: 'Kopyalamaya izin ver', kind: 'check', value: false }, { key: 'note', label: 'Not ve form doldurmaya izin ver', kind: 'check', value: true }],
    warn: 'İzin kısıtlaması bir ricadır; bazı programlar uymaz. İçeriği gizli tutan, açma parolasıdır.' },
  { id: 'unprotect', name: 'Parolayı kaldır', group: 'Koruma', hint: 'Yetki parolası gerekir', action: 'Kaldır', fields: [{ key: 'owner', label: 'Yetki parolası', kind: 'password', hint: 'Belgeyi bu parolayla açtıysan boş bırak.' }] },
  { id: 'redactRect', name: 'Kalıcı karart', group: 'Koruma', hint: 'Çizdiğin alandaki bilgi dosyadan silinir', action: 'Kalıcı olarak karart', pick: 'Yok edilecek alanı çiz',
    warn: 'Alandaki yazı ve resim geri getirilemez. Kaydedene kadar Geri al ile dönebilirsin. Alanda resim ya da not varsa sayfanın tamamı görüntüye çevrilir.' },
  { id: 'redactText', name: 'Yazıyı bul ve karart', group: 'Koruma', hint: 'Ad, numara gibi her geçtiği yerde', action: 'Kalıcı olarak karart', fields: [
    { key: 'words', label: 'Aranacaklar', kind: 'area', required: true, hint: 'Her satıra bir tane.' }], warn: 'Taranmış sayfalardaki yazılar bulunmaz; önce OCR uygula ya da alanı elle karart. Sonucu gözünle kontrol et.' },
  { id: 'sanitize', name: 'Gizli bilgileri temizle', group: 'Koruma', hint: 'Yazar, ekler, notlar, bağlantılar, betikler', action: 'Temizle', batch: true, fields: [
    { key: 'meta', label: 'Belge bilgileri ve düzenleme geçmişi', kind: 'check', value: true }, { key: 'scripts', label: 'JavaScript ve kendiliğinden çalışan işlemler', kind: 'check', value: true },
    { key: 'files', label: 'Ekli dosyalar', kind: 'check', value: true }, { key: 'notes', label: 'Notlar', kind: 'check', value: false }, { key: 'links', label: 'Bağlantılar', kind: 'check', value: false },
    { key: 'forms', label: 'Form alanlarını düz yazıya çevir', kind: 'check', value: false }] },

  { id: 'shrink', name: 'Dosyayı küçült', group: 'Dosya', hint: 'Resimleri yeniden sıkıştırır', action: 'Küçült', batch: true, fields: [
    { key: 'level', label: 'Kalite', kind: 'select', value: '150', options: [['220', 'Yüksek (baskı)'], ['150', 'Orta (paylaşım)'], ['96', 'Düşük (yalnızca ekran)']] }] },
  { id: 'meta', name: 'Belge bilgilerini düzenle', group: 'Dosya', hint: 'Başlık, yazar, konu, anahtar sözcükler', action: 'Kaydet', fields: [
    { key: 'Title', label: 'Başlık', kind: 'text' }, { key: 'Author', label: 'Yazar', kind: 'text' }, { key: 'Subject', label: 'Konu', kind: 'text' }, { key: 'Keywords', label: 'Anahtar sözcükler', kind: 'text' }] },
  { id: 'flatten', name: 'Notları ve formu düzleştir', group: 'Dosya', hint: 'Değiştirilemeyen sayfa içeriğine çevirir', action: 'Düzleştir', batch: true, fields: [pages] },
  { id: 'imagesToPdf', name: 'Resimlerden PDF', group: 'Dönüştürme', hint: 'Her resim bir sayfa olur', action: 'Oluştur', free: true, fields: [
    { key: 'files', label: 'Resimler', kind: 'files', types: IMAGES, required: true }, { key: 'size', label: 'Sayfa', kind: 'select', value: 'fit', options: [['fit', 'Resmin boyutunda'], ['a4', 'A4, kenar boşluklu']] }] },
  { id: 'clipboard', name: 'Panodan PDF', group: 'Dönüştürme', hint: 'Kopyaladığın resim ya da yazıdan', action: 'Oluştur', free: true },
  { id: 'export', name: 'Word, Excel, PowerPoint’e aktar', group: 'Dönüştürme', hint: 'Ayrıca web sayfası, RTF, CSV, Markdown, XML ve düz yazı', action: 'Aktar', fields: [
    { key: 'format', label: 'Biçim', kind: 'select', value: 'docx', options: [['docx', 'Word (docx)'], ['xlsx', 'Excel (xlsx)'], ['pptx', 'PowerPoint (pptx)'], ['html', 'Web sayfası (html)'], ['rtf', 'Zengin metin (rtf)'], ['txt', 'Düz yazı (txt)'], ['csv', 'Tablo (csv)'], ['md', 'Markdown (md)'], ['xml', 'XML']] },
    pages, { key: 'comma', label: 'Belgede ondalık ayırıcı', kind: 'select', value: 'comma', options: [['comma', 'Virgül: 1.234,56'], ['dot', 'Nokta: 1,234.56']], when: ['format', 'xlsx', 'csv'] }] },
  { id: 'exportImages', name: 'Sayfaları resme çevir', group: 'Dönüştürme', hint: 'PNG, JPEG, TIFF, PostScript', action: 'Klasör seç ve kaydet', fields: [
    { key: 'format', label: 'Biçim', kind: 'select', value: 'png', options: [['png', 'PNG'], ['jpg', 'JPEG'], ['tiff', 'TIFF (tek dosya)'], ['ps', 'PostScript (görüntü olarak)'], ['eps', 'EPS (görüntü olarak)']] },
    { key: 'dpi', label: 'Çözünürlük (dpi)', kind: 'number', value: 150, min: 36, max: 600 }, pages] },
  { id: 'extractImages', name: 'Resimleri ayıkla', group: 'Dönüştürme', hint: 'Belgenin içindeki resimleri kaydeder', action: 'Bul' },
  { id: 'fromFile', name: 'Dosyadan PDF', group: 'Dönüştürme', hint: 'Word, Excel, PowerPoint, web sayfası, Markdown, yazı', action: 'Oluştur', free: true, fields: [
    { key: 'files', label: 'Dosyalar', kind: 'files', required: true, types: ['docx', 'doc', 'rtf', 'odt', 'xlsx', 'xls', 'csv', 'ods', 'pptx', 'ppt', 'odp', 'html', 'htm', 'txt', 'md'], hint: 'Office dosyaları için bilgisayarda Microsoft Office ya da LibreOffice gerekir.' }] },
  { id: 'fromWeb', name: 'Web sayfasından PDF', group: 'Dönüştürme', hint: 'Adresi yaz, sayfa PDF olsun', action: 'Oluştur', free: true, fields: [
    { key: 'url', label: 'Adres', kind: 'text', required: true }, { key: 'whole', label: 'Sayfalara bölme, tek uzun sayfa yap', kind: 'check', value: false },
    { key: 'background', label: 'Arka plan renklerini koru', kind: 'check', value: true }, { key: 'landscape', label: 'Yatay', kind: 'check', value: false, when: ['whole', false] }] },
  { id: 'mail', name: 'E-postayla gönder', group: 'Dosya', hint: 'Belge ekli bir taslak açar, kendiliğinden göndermez', action: 'Taslak aç' },

  { id: 'ocr', name: 'Yazıları tanı (OCR)', group: 'Tarama', hint: 'Taranmış belgede arama ve kopyalama yapılabilir', action: 'Tanı', batch: true, fields: [
    { key: 'langs', label: 'Belgenin dili', kind: 'select', value: 'tur+eng', options: [['tur+eng', 'Türkçe ve İngilizce'], ['tur', 'Yalnızca Türkçe'], ['eng', 'Yalnızca İngilizce']] }, pages,
    { key: 'skip', label: 'Yazısı olan sayfaları atla', kind: 'check', value: true }, { key: 'deskew', label: 'Eğri taranmış sayfaları düzelt', kind: 'check', value: true, hint: 'Belgen bilgisayarından çıkmaz; tanıma internetsiz yapılır.' }] },
  { id: 'scanEdit', name: 'Taramayı düzenlenebilir yap', group: 'Tarama', hint: 'Taranmış yazılar, değiştirilebilen gerçek yazı olur', action: 'Çevir', fields: [
    { key: 'langs', label: 'Belgenin dili', kind: 'select', value: 'tur+eng', options: [['tur+eng', 'Türkçe ve İngilizce'], ['tur', 'Yalnızca Türkçe'], ['eng', 'Yalnızca İngilizce']] }, pages],
    warn: 'Yazılar benzer bir yazı tipiyle yeniden yazılır. Logo, çizgi ve imzalar görüntü olarak kalır. Tanıma hatalarına karşı sonucu gözünle kontrol et; Geri al ile eski hâline dönersin.' },
  { id: 'scan', name: 'Tarayıcıdan al', group: 'Tarama', hint: 'Bağlı tarayıcıdan yeni belge', action: 'Tara', free: true },
  { id: 'cleanScan', name: 'Taranmış sayfayı temizle', group: 'Tarama', hint: 'Gölgeyi ve sararmayı siler, zemini beyazlatır', action: 'Temizle', batch: true, fields: [
    { key: 'mode', label: 'Sonuç', kind: 'select', value: 'color', options: [['color', 'Renkli'], ['gray', 'Gri'], ['bw', 'Siyah beyaz']] }, pages],
    warn: 'Sayfa tek bir görüntüye çevrilir; içindeki seçilebilir yazı ve notlar kalkar. Yazıları bundan sonra tanıt.' },

  { id: 'speak', name: 'Sesli oku', group: 'Okuma', hint: 'Bulunduğun sayfadan başlayarak okur', action: '', local: 'speak' },
  { id: 'reflow', name: 'Düz metin görünümü', group: 'Okuma', hint: 'Büyük yazı, tek sütun; ekran okuyucuya uygun', action: '', local: 'reflow' },
  { id: 'autoScroll', name: 'Kendiliğinden kaydır', group: 'Okuma', hint: 'Sayfayı ayarladığın hızda akıtır', action: '', local: 'autoScroll' },
  { id: 'lens', name: 'Büyüteç', group: 'Okuma', hint: 'Farenin altını büyük gösterir', action: '', local: 'lens' },
  { id: 'zoomArea', name: 'Alana yakınlaş', group: 'Okuma', hint: 'Çizdiğin alan ekrana sığar', action: '', local: 'zoomArea', pick: 'Yakından görmek istediğin alanı çiz' },
  { id: 'turnView', name: 'Görünümü döndür', group: 'Okuma', hint: 'Yalnızca ekranda; belge değişmez', action: '', local: 'turnView' },
  { id: 'split2', name: 'Yan yana iki görünüm', group: 'Okuma', hint: 'Aynı belgenin iki yerine birden bak', action: '', local: 'divide' },

  { id: 'snapshot', name: 'Anlık görüntü al', group: 'Yorumlar', hint: 'Çizdiğin alanı resim olarak kopyalar ya da kaydeder', action: 'Al', pick: 'Görüntüsünü almak istediğin alanı çiz', fields: [
    { key: 'to', label: 'Nereye', kind: 'select', value: 'clipboard', options: [['clipboard', 'Panoya'], ['file', 'PNG dosyasına']] },
    { key: 'dpi', label: 'Çözünürlük (dpi)', kind: 'number', value: 200, min: 72, max: 600 }] },
  { id: 'noteSummary', name: 'Not özeti çıkar', group: 'Yorumlar', hint: 'Bütün notlar ve yanıtlar, yazdırılabilir bir belgede', action: '' },
  { id: 'exportNotes', name: 'Notları dışa aktar', group: 'Yorumlar', hint: 'FDF ya da XFDF dosyası', action: 'Kaydet', batch: true, fields: [
    { key: 'format', label: 'Biçim', kind: 'select', value: 'xfdf', options: [['xfdf', 'XFDF (XML)'], ['fdf', 'FDF (görünümleriyle birlikte)']] }] },
  { id: 'importNotes', name: 'Notları içe aktar', group: 'Yorumlar', hint: 'FDF ya da XFDF dosyasındaki notları ekler', action: 'Ekle', fields: [{ key: 'files', label: 'Not dosyası', kind: 'files', types: ['fdf', 'xfdf'], one: true, required: true }] },
  { id: 'folderSearch', name: 'Klasörde ara', group: 'Dosya', hint: 'Bir klasördeki bütün PDF’lerin içinde', action: 'Klasör seç ve ara', free: true, fields: [
    { key: 'query', label: 'Aranacak yazı', kind: 'text', required: true }, { key: 'deep', label: 'Alt klasörlerde de ara', kind: 'check', value: true },
    { key: 'matchCase', label: 'Büyük küçük harf ayrı sayılsın', kind: 'check', value: false }, { key: 'accents', label: 'Aksanlar ayrı sayılsın (ş ile s gibi)', kind: 'check', value: false },
    { key: 'word', label: 'Yalnızca tam sözcük', kind: 'check', value: false }, { key: 'near', label: 'Sözcükler yakın olsun, bitişik olması gerekmesin', kind: 'check', value: false },
    { key: 'keep', label: 'Dizin oluştur', kind: 'check', value: false, hint: 'Sonraki aramalar hızlanır. Belgelerin yazısı bu bilgisayarda, uygulamanın klasöründe saklanır.' }] },
  { id: 'clearIndex', name: 'Arama dizinini sil', group: 'Dosya', hint: 'Klasör araması için saklanan yazılar', action: '', free: true },
  { id: 'editText', name: 'Yazıyı değiştir', group: 'Düzenleme ve form', hint: 'Sayfadaki bir satırı düzeltir ya da siler', action: 'Değiştir', pick: 'Değiştirmek istediğin satıra tıkla', point: true, fields: [
    { key: 'text', label: 'Satırın yeni hâli', kind: 'text', value: '', hint: 'Boş bırakırsan satır silinir.' }, { key: 'size', label: 'Boyut (punto)', kind: 'number', value: 12, min: 1, max: 500 },
    { key: 'color', label: 'Renk', kind: 'color', value: '#000000' }, { key: 'fit', label: 'Uzarsa eski genişliğe sığdır', kind: 'check', value: false }],
    warn: 'Satır sonraki satırlara taşmaz. Yeni harfler belgenin yazı tipinde yoksa satır Arimo ile yazılır.' },
  { id: 'removeObject', name: 'Resim ya da nesne sil', group: 'Düzenleme ve form', hint: 'Sayfada tıkladığın öge', action: 'Sil', pick: 'Silmek istediğin resme ya da çizime tıkla', point: true, fields: [{ key: 'only', label: 'Ne silinsin', kind: 'select', value: 'image', options: [['image', 'Yalnızca resim'], ['any', 'En üstteki öge (yazı, çizim, resim)']] }] },
  { id: 'moveObject', name: 'Nesneyi taşı ya da döndür', group: 'Düzenleme ve form', hint: 'Tıkladığın resim, çizim ya da yazı', action: 'Uygula', pick: 'Taşımak istediğin ögeye tıkla', point: true, fields: [
    { key: 'dx', label: 'Sağa (mm)', kind: 'number', value: 0, min: -2000, max: 2000 }, { key: 'dy', label: 'Aşağı (mm)', kind: 'number', value: 0, min: -2000, max: 2000 },
    { key: 'scale', label: 'Boyut (%)', kind: 'number', value: 100, min: 1, max: 1000 }, { key: 'angle', label: 'Sağa döndür (derece)', kind: 'number', value: 0, min: -360, max: 360 }] },
  { id: 'addField', name: 'Form alanı ekle', group: 'Düzenleme ve form', hint: 'Metin, onay kutusu, seçenek, liste, hesap', action: 'Ekle', pick: 'Alanın yerini çiz', fields: [
    { key: 'kind', label: 'Tür', kind: 'select', value: 'text', options: [['text', 'Metin'], ['checkbox', 'Onay kutusu'], ['radio', 'Tek seçimli düğme'], ['combo', 'Açılır liste'], ['list', 'Liste']] },
    { key: 'name', label: 'Alan adı', kind: 'text', required: true, hint: 'Tek seçimli düğmelerde aynı ad, aynı grup demektir.' }, { key: 'label', label: 'Açıklama', kind: 'text', hint: 'Fareyle üstüne gelince ve ekran okuyucuda görünür.' },
    { key: 'choice', label: 'Bu düğmenin değeri', kind: 'text', when: ['kind', 'radio'], required: true }, { key: 'options', label: 'Seçenekler', kind: 'area', when: ['kind', 'combo', 'list'], required: true, hint: 'Her satıra bir tane.' },
    { key: 'calc', label: 'Hesap', kind: 'select', value: '', when: ['kind', 'text'], options: [['', 'Yok'], ['SUM', 'Topla'], ['PRD', 'Çarp'], ['AVG', 'Ortalama'], ['MIN', 'En küçük'], ['MAX', 'En büyük']] },
    { key: 'of', label: 'Hesaba girecek alanlar', kind: 'text', when: ['calc', 'SUM', 'PRD', 'AVG', 'MIN', 'MAX'], required: true, hint: 'Alan adları, virgülle: fiyat, adet' }, { key: 'digits', label: 'Ondalık basamak', kind: 'number', value: 2, min: 0, max: 8, when: ['calc', 'SUM', 'PRD', 'AVG', 'MIN', 'MAX'] },
    { key: 'value', label: 'İlk değer', kind: 'text', when: ['kind', 'text', 'combo', 'list'] }, { key: 'multiline', label: 'Birden çok satır', kind: 'check', value: false, when: ['kind', 'text'] },
    { key: 'max', label: 'En çok karakter (0: sınırsız)', kind: 'number', value: 0, min: 0, max: 100000, when: ['kind', 'text'] }, { key: 'size', label: 'Yazı boyutu (0: kendiliğinden)', kind: 'number', value: 0, min: 0, max: 200, when: ['kind', 'text'] },
    { key: 'align', label: 'Hizalama', kind: 'select', value: 'left', options: [['left', 'Sola'], ['center', 'Ortaya'], ['right', 'Sağa']], when: ['kind', 'text'] },
    { key: 'required', label: 'Zorunlu', kind: 'check', value: false }, { key: 'readOnly', label: 'Salt okunur', kind: 'check', value: false }] },
  { id: 'removeField', name: 'Form alanı sil', group: 'Düzenleme ve form', hint: 'Tıkladığın alan', action: '', pick: 'Silmek istediğin alana tıkla', point: true },
  { id: 'barcode', name: 'Barkod ya da karekod ekle', group: 'Düzenleme ve form', hint: 'Yazdığın metinden ya da form verisinden', action: 'Ekle', pick: 'Barkodun yerini çiz', fields: [
    { key: 'kind', label: 'Tür', kind: 'select', value: 'qr', options: [['qr', 'Karekod (QR)'], ['code128', 'Çizgi barkod (Code 128)']] }, { key: 'from', label: 'İçerik', kind: 'select', value: 'text', options: [['text', 'Yazacağım metin'], ['form', 'Formun şu anki verisi']] },
    { key: 'text', label: 'Metin', kind: 'area', when: ['from', 'text'], required: true }] },
  { id: 'edit', name: 'PDF Düzenle', group: 'Düzenleme ve form', hint: 'Yazıya tıkla, yerinde değiştir; resmi taşı, boyutlandır', action: '', local: 'edit' },
  { id: 'sign', name: 'İmzala', group: 'Koruma', hint: 'e-imza kartı, dosya ya da çizimle', action: '', local: 'sign' },
  { id: 'measure', name: 'Ölç', group: 'Ölçme', hint: 'Mesafe, çevre ve alan; ölçekli', action: '', local: 'measure' },
  { id: 'rulers', name: 'Cetvel, ızgara ve kılavuz', group: 'Ölçme', hint: 'İmlecin yeri ve coğrafi konum da burada', action: '', local: 'guides' },
  { id: 'layers', name: 'Katmanlar', group: 'Ölçme', hint: 'Çizim katmanlarını göster ya da gizle', action: '', local: 'layers' },
  { id: 'compare', name: 'Belgeleri karşılaştır', group: 'Karşılaştırma ve toplu işlem', hint: 'Açık belgeyi eski sürümüyle karşılaştırır', action: 'Karşılaştır', fields: [
    { key: 'files', label: 'Eski sürüm', kind: 'files', types: ['pdf'], one: true, required: true }, { key: 'password', label: 'Eski belgenin parolası (varsa)', kind: 'password', value: '' },
    { key: 'look', label: 'Resim ve çizim farklarına da bak', kind: 'check', value: true }, { key: 'mark', label: 'Farkları işaretli bir kopyada göster', kind: 'check', value: true }] },
  { id: 'batch', name: 'Toplu işlem', group: 'Karşılaştırma ve toplu işlem', hint: 'Aynı adımları birçok dosyaya uygular; adımlar saklanabilir', action: 'Çalıştır', free: true },
  { id: 'preflight', name: 'Ön denetim', group: 'Baskı ve standartlar', hint: 'PDF/A, PDF/X, PDF/E, PDF/UA ve genel baskı', action: 'Denetle', fields: [
    { key: 'profile', label: 'Neye göre', kind: 'select', value: 'print', options: [['print', 'Baskı öncesi genel'], ['x', 'PDF/X-4 (baskı)'], ['a', 'PDF/A (arşiv)'], ['e', 'PDF/E (teknik belge)'], ['ua', 'PDF/UA (erişilebilirlik)']] }] },
  { id: 'pdfa', name: 'PDF/A’ya çevir', group: 'Baskı ve standartlar', hint: 'Uzun süreli saklama biçimi', action: 'Çevir', batch: true, fields: [
    { key: 'part', label: 'Biçim', kind: 'select', value: '2', options: [['2', 'PDF/A-2b'], ['3', 'PDF/A-3b (ekli dosyalar kalır)']] }],
    warn: 'Yazı tipi gömülü olmayan ya da CMYK renkli sayfalar görüntüye çevrilir; yazıları aranabilir kalır. Betikler, ses ve video çıkarılır.' },
  { id: 'proof', name: 'Baskı önizleme', group: 'Baskı ve standartlar', hint: 'Gri, mürekkep kalıpları ve baskı sınırları', action: '', local: 'proof' },
  { id: 'pageBox', name: 'Baskı sınırlarını yaz', group: 'Baskı ve standartlar', hint: 'Kesim, taşma ve içerik kutusu', action: 'Uygula', batch: true, fields: [
    { key: 'box', label: 'Sınır', kind: 'select', value: 'trim', options: [['trim', 'Kesim (TrimBox)'], ['bleed', 'Taşma (BleedBox)'], ['art', 'İçerik (ArtBox)']] },
    { key: 'inset', label: 'Sayfa kenarından içeri (mm)', kind: 'number', value: 3, min: 0, max: 500 }, pages] },
  { id: 'media', name: 'Ses ve video', group: 'Dosya', hint: 'Belgedeki ses ve videoyu oynatır ya da kaydeder', action: '', local: 'media' },
  { id: 'scripts', name: 'JavaScript’i göster', group: 'Koruma', hint: 'Belgenin içindeki betikleri listeler', action: '' },
  { id: 'dropScripts', name: 'JavaScript’i sil', group: 'Koruma', hint: 'Betikleri ve kendiliğinden çalışan işlemleri kaldırır', action: 'Sil', batch: true, warn: 'Formdaki kendiliğinden hesap ve biçimler de kalkar.' },
  { id: 'xfa', name: 'XFA verisini kaydet', group: 'Düzenleme ve form', hint: 'Eski tür devlet formlarındaki veriyi XML olarak alır', action: 'Kaydet', fields: [
    { key: 'what', label: 'Ne kaydedilsin', kind: 'select', value: 'data', options: [['data', 'Yalnızca doldurulan veri'], ['all', 'Formun tamamı']] }] },
  { id: 'dests', name: 'Adlandırılmış hedefler', group: 'İçerik ekleme', hint: 'Belgenin ad verilmiş yerlerini listeler', action: '' },
  { id: 'addDest', name: 'Hedefe ad ver', group: 'İçerik ekleme', hint: 'Dışarıdan dosya.pdf#ad ile gidilen yer', action: 'Ekle', pick: 'Hedefin yerine tıkla', point: true, fields: [{ key: 'name', label: 'Ad', kind: 'text', required: true }] },
  { id: 'exportForm', name: 'Form verisini kaydet', group: 'Düzenleme ve form', hint: 'FDF, XFDF, CSV ya da JSON', action: 'Kaydet', batch: true, fields: [
    { key: 'format', label: 'Biçim', kind: 'select', value: 'csv', options: [['csv', 'CSV (Excel açar)'], ['json', 'JSON'], ['xfdf', 'XFDF'], ['fdf', 'FDF']] }] },
  { id: 'importForm', name: 'Formu dosyadan doldur', group: 'Düzenleme ve form', hint: 'FDF, XFDF, CSV ya da JSON', action: 'Doldur', fields: [
    { key: 'files', label: 'Veri dosyası', kind: 'files', types: ['fdf', 'xfdf', 'csv', 'txt', 'json'], one: true, required: true },
    { key: 'row', label: 'CSV satırı', kind: 'number', value: 1, min: 1, max: 100000, hint: 'İlk satır alan adlarıdır; 1, onun altındaki satırdır.' }] }
]

/** "1-3, 7" metnini sıfırdan başlayan sayfa sıralarına çevirir; boş metin bütün sayfalardır. */
export function parsePages(text: string, count: number): number[] {
  if (!text.trim()) return Array.from({ length: count }, (_, i) => i)
  const out = new Set<number>()
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+)?)?$/.exec(part)
    const from = Number(m?.[1])
    const to = !m ? 0 : m[2] ? Number(m[2]) : part.includes('-') ? count : from
    if (!m || from < 1 || to < from || to > count) throw new Error(`Sayfa aralığı anlaşılamadı: “${part}”. Belgede ${count} sayfa var.`)
    for (let i = from; i <= to; i++) out.add(i - 1)
  }
  return [...out].sort((a, b) => a - b)
}
export const visible = (f: FieldSpec, v: Values): boolean => !f.when || f.when.slice(1).includes(v[f.when[0]])
export interface Step { tool: string; values: Values }
export interface Recipe { name: string; steps: Step[] }
/** Dışarıdan gelen adımlar: yalnızca toplu çalışabilen araçlar ve onların bilinen alanları kalır. */
export function cleanSteps(v: unknown, secrets = true): Step[] {
  return (Array.isArray(v) ? v : []).slice(0, 20).flatMap((s: Partial<Step> | null) => {
    const t = TOOLS.find((q) => q.id === s?.tool && q.batch)
    if (!t) return []
    const given = (s!.values && typeof s!.values === 'object' ? s!.values : {}) as Values
    const values: Values = defaults(t)
    for (const f of t.fields ?? []) {
      const x = given[f.key]
      if (f.kind === 'password' && !secrets) { values[f.key] = ''; continue }
      if (typeof x === typeof values[f.key] && Array.isArray(x) === Array.isArray(values[f.key]) && JSON.stringify(x).length < 20_000) values[f.key] = x
      else if (f.kind === 'number' && typeof x === 'string') values[f.key] = x
    }
    return [{ tool: t.id, values }]
  })
}
export const cleanRecipes = (v: unknown): Recipe[] => (Array.isArray(v) ? v : []).slice(0, 50).flatMap((r: Partial<Recipe> | null) => {
  const steps = cleanSteps(r?.steps, false)
  return typeof r?.name === 'string' && r.name.trim() && steps.length ? [{ name: r.name.trim().slice(0, 60), steps }] : []
})
export const defaults = (t: ToolSpec): Values => Object.fromEntries((t.fields ?? []).map((f) => [f.key, f.value ?? (f.kind === 'files' ? [] : f.kind === 'check' ? false : '')]))
