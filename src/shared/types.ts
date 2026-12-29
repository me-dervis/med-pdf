export interface PageSize { width: number; height: number }
export interface Attachment { key: string; name: string; size: number; page: number | null }
export interface OutlineItem { title: string; page: number | null; children: OutlineItem[] }
export interface DocInfo {
  pages: PageSize[]
  title: string
  signatures: number
  encrypted: boolean
  attachments: Attachment[]
  outline: OutlineItem[]
}
export interface Rect { x: number; y: number; w: number; h: number }
/** `edges`: her harfin sol kenarı ve en sonda son harfin sağ kenarı, `x`e göre. Yalnızca soldan sağa okunan satırlarda vardır. */
export interface TextRun extends Rect { text: string; edges?: number[] }
export interface SearchHit { page: number; rects: Rect[] }
export interface Bitmap { width: number; height: number; data: Uint8Array }

export type Color = [number, number, number]
export type NoteKind = 'highlight' | 'underline' | 'strikeout' | 'ink' | 'comment' | 'text' | 'stamp' | 'shape' | 'caret' | 'file' | 'tick'
/** Sayfadaki not. `index` yalnızca okunduğu sürümde geçerlidir. */
export interface Note { index: number; kind: NoteKind; rect: Rect; text: string; author: string; time: string; editable: boolean; movable: boolean
  /** Yanıtsa, bağlı olduğu notun sırası. */
  replyTo: number | null }
export interface Field {
  index: number
  kind: 'text' | 'checkbox' | 'radio' | 'combo' | 'list'
  rect: Rect
  name: string
  label: string
  value: string
  checked: boolean
  options: string[]
  readOnly: boolean
  required: boolean
  multiline: boolean
  password: boolean
  /** Açılır listeye listede olmayan bir değer de yazılabilir. */
  editable: boolean
  maxLength: number | null
  /** Belge bu alanı, MED-PDF'in tanımadığı bir betikle hesaplıyor. */
  calculated: boolean
}
export interface PageMarks { notes: Note[]; fields: Field[] }
export interface NoteItem extends Note { page: number }
export type NewNote = { page: number; color: Color } & (
  | { kind: 'highlight' | 'underline' | 'strikeout'; rects: Rect[] }
  | { kind: 'ink'; strokes: [number, number][][]; width: number }
  | { kind: 'line' | 'arrow'; from: [number, number]; to: [number, number]; width: number; text?: string }
  | { kind: 'polygon' | 'polyline' | 'cloud'; points: [number, number][]; width: number; text?: string }
  /** Form üstüne konan işaretler. */
  | { kind: 'cross' | 'check' | 'dot'; x: number; y: number; size: number }
  | { kind: 'ring'; x: number; y: number; w: number; h: number; width: number }
  /** Araya metin ekleme; x ve y, harflerin arasındaki yerin üst ucudur. */
  | { kind: 'caret'; x: number; y: number; h: number; text: string }
  /** Üstü çizilen yazı ile yerine geçecek metin; tek bir düzeltme sayılır. */
  | { kind: 'replace'; rects: Rect[]; text: string }
  | { kind: 'rect' | 'oval'; x: number; y: number; w: number; h: number; width: number }
  | { kind: 'comment'; x: number; y: number; text: string }
  /** `boxed` çerçeveli metin yorumudur; `tip` varsa kutudan o noktaya ok çıkar. */
  | { kind: 'text'; x: number; y: number; width: number; text: string; size: number; boxed?: boolean; tip?: [number, number] }
  | { kind: 'stamp'; x: number; y: number; text: string })

export type Edit =
  /** `author` alanını ana süreç tercihlerden doldurur. */
  | { type: 'notes'; notes: NewNote[]; author?: string }
  | { type: 'reply'; page: number; index: number; text: string; author?: string }
  /** Görünümü olmayan (dışarıdan alınmış) notları çizer. */
  | { type: 'dress' }
  /** Adı tutan alanları doldurur; salt okunur ve değeri uymayan alanlar atlanır. */
  | { type: 'formData'; values: { name: string; value: string | string[] }[] }
  | { type: 'noteText'; page: number; index: number; text: string }
  | { type: 'noteMove'; page: number; index: number; x: number; y: number }
  | { type: 'noteDelete'; page: number; index: number }
  /** Silgi yalnızca serbest çizimlere işler. */
  | { type: 'erase'; page: number; paths: [number, number][][]; radius: number }
  /** Dosyayı ana süreç seçtirir ve doldurur. */
  | { type: 'attachNote'; page: number; x: number; y: number; color: Color; author?: string; file?: { name: string; bytes: Uint8Array } }
  | { type: 'field'; page: number; index: number; value: string | boolean }
  | { type: 'rotate'; pages: number[]; by: 90 | -90 }
  | { type: 'delete'; pages: number[] }
  | { type: 'move'; from: number; to: number }
  | { type: 'insert'; bytes: Uint8Array; at: number }
  | { type: 'attach'; name: string; bytes: Uint8Array }
  | { type: 'detach'; key: string }
  | { type: 'stamp'; page: number; rect: Rect; image: Uint8Array }
  /** Tek adımda geri alınan birden çok değişiklik. */
  | { type: 'many'; edits: Edit[] }
  | ContentEdit

export type ContentEdit =
  | { type: 'blank'; at: number; w: number; h: number }
  /** `pdf` içindeki `source` sayfasını, ekranda görünen `page` sayfasının tamamına serer. */
  | { type: 'overlay'; pdf: Uint8Array; tag: string; under: boolean; pages: { page: number; source: number }[] }
  | { type: 'removeOverlay'; tag: string; pages: number[]; quiet?: boolean }
  /** İkisi de yoksa kırpma kaldırılır. */
  | { type: 'crop'; pages: number[]; rect?: Rect; margins?: { left: number; top: number; right: number; bottom: number } }
  | { type: 'box'; box: 'trim' | 'bleed' | 'art'; pages: number[]; inset: number }
  | { type: 'links'; items: { page: number; rect: Rect; uri?: string; target?: number }[] }
  | { type: 'unlink'; pages: number[] }
  /** `path`: kökten başlayarak kardeşler arasındaki sıra. */
  | { type: 'bookmark'; op: 'add'; items: { title: string; page: number; y?: number; parent?: number[] }[] }
  | { type: 'bookmark'; op: 'rename'; path: number[]; title: string }
  | { type: 'bookmark'; op: 'aim'; path: number[]; page: number; y: number }
  | { type: 'bookmark'; op: 'delete'; path: number[] }
  | { type: 'meta'; values: Partial<Record<'Title' | 'Author' | 'Subject' | 'Keywords' | 'Creator' | 'Producer', string>> }
  | { type: 'redact'; items: { page: number; rect: Rect }[] }
  | { type: 'shrink'; dpi: number; quality: number }
  | { type: 'flatten'; pages: number[] }
  /** Sayfanın içeriğini merkezi çevresinde döndürür; `angle`, saat yönünün tersine olan ve düzeltilecek eğikliktir (derece). */
  | { type: 'straighten'; page: number; angle: number }
  /** Taranmış sayfanın zeminini beyazlatır; sayfa tek bir görüntü olur. */
  | { type: 'cleanScan'; pages: number[]; mode: 'color' | 'gray' | 'bw' }
  | { type: 'removeObject'; page: number; index: number }
  /** Noktadaki satırın yazısı; boşsa satır silinir. `fit`: uzun yazı eski genişliğe sığdırılır. */
  | { type: 'replaceText'; page: number; x: number; y: number; text: string; size: number; color: Color; fit: boolean }
  | { type: 'removeAt'; page: number; x: number; y: number; only: 'any' | 'image' }
  | { type: 'moveAt'; page: number; x: number; y: number; dx: number; dy: number; scale: number; angle: number }
  /** Düzenleme kipindeki kutu; `guard`, kutunun hâlâ aynı yerde olduğunu doğrular. `force`: sayfada korunamayan bir ayrıntı olsa da uygulanır. */
  | { type: 'block'; page: number; block: number; guard: string; change: BlockChange; force?: boolean }
  /** Taranmış sayfanın tanınan yazıları gerçek yazı olur; görüntüden silinir, geri kalan görüntü olduğu gibi durur. */
  /** `picture`: yazıları önceden silinmiş sayfa; yoksa motor kendi hazırlar. */
  | { type: 'lift'; page: number; dpi: number; words: LiftWord[]; picture?: Uint8Array; rules?: LiftRule[] }
  | { type: 'addText'; page: number; x: number; y: number; width: number; lines: EditRun[][]; align: Align; force?: boolean }
/** Düzenleme sayfanın başka bir yerini bozacaksa motorun verdiği ileti; pencere bunu görünce kullanıcıya sorar. */
export const SIDE_EFFECT = 'Bu sayfadaki bazı gölge ya da saydam bölümler düzenlemeden sonra aynı görünmeyecek.'
/** Uzayan yazı alttakileri sayfanın dışına itecekse motorun verdiği ileti. */
export const NO_ROOM = 'Yazı uzayınca bu sayfaya sığmıyor; alttaki bölümler sıkışacak ya da sayfanın dışında kalacak.'
/** `ink`: sözcüğün görüntüde kapladığı yer. */
export interface LiftWord { text: string; x: number; base: number; ink: Rect; size: number; stretch: number; bold: boolean; italic: boolean; color: Color; family: string }
/** Taranmış görüntüdeki tablo çizgisi: `at` yeri, `a` ile `b` iki ucu. */
export interface LiftRule { down: boolean; at: number; a: number; b: number; thick: number; color: Color }
export type Align = 'left' | 'center' | 'right' | 'justify'
/** `source`: yazı tipi belgeden alınan parçanın numarası. `family` doluysa bilgisayardaki o yazı tipi kullanılır. */
export interface RunStyle { source: number; family: string | null; /** Bilgisayardaki en yakın yazı tipi; yazarken ekranda bu görünür. */ near: string; size: number; color: Color; bold: boolean; italic: boolean; stretch: number; track: number; /** Üst ve alt simgenin satırdan yüksekliği. */ rise?: number; /** Hangi harf olduğu dosyada yazmayan işaretlerin ekrandaki yazı tipi. */ drawn?: string }
export interface EditRun { text: string; style: RunStyle }
/** `soft`: satır, yazı sığmadığı için bitmiştir; paragraf sonraki satırda sürer. */
export interface EditLine { runs: EditRun[]; rect: Rect; base: number; soft: boolean; /** Madde işaretinden sonraki yazının işarete uzaklığı; alt satırlar buradan başlar. */ hang?: number }
export interface EditBlock { index: number; guard: string; kind: 'text' | 'image'; rect: Rect; angle: number; lines: EditLine[]; align: Align; pitch: number; fonts: string[]; nested: boolean; /** Tek satırlık yazının alt satıra geçmeden uzayabileceği genişlik. */ room?: number }
export interface EditPage { blocks: EditBlock[]; /** Yazıları resim ya da çizim olarak duran sayfa. */ scanned: boolean; families: string[]; /** `RunStyle.drawn` adıyla kullanılan yazı tipleri. */ glyphs?: { family: string; data: Uint8Array }[] }
/** `from`: satırın özgün sırası. `same`: satır hiç değişmedi, yalnızca yeri kayabilir. */
export interface OutLine { from: number | null; same: boolean; runs: EditRun[]; /** Paragraf sonraki satırda sürüyor. */ soft?: boolean }
export type BlockChange =
  | { do: 'text'; lines: OutLine[]; align: Align; /** Satır aralığının çarpanı. */ spread: number; x?: number; width?: number }
  | { do: 'move'; dx: number; dy: number }
  | { do: 'fit'; rect: Rect }
  | { do: 'turn'; by: 90 | -90 }
  | { do: 'flip'; axis: 'x' | 'y' }
  | { do: 'order'; to: 'front' | 'back' }
  | { do: 'delete' }
/** Tıklanan yazı satırı. */
export interface TextLine { text: string; size: number; color: Color; rect: Rect; bold: boolean }
export interface PageLink { rect: Rect; page: number | null; uri: string | null }

export interface DocState {
  id: string
  name: string
  path: string | null
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  /** Her değişiklikte artar; önbelleğe alınmış sayfa görüntülerini geçersiz kılar. */
  revision: number
  info: DocInfo
}
export type OpenResult =
  | { status: 'ok'; doc: DocState; page?: number }
  | { status: 'password'; token: string; name: string; wrong: boolean }
  | { status: 'error'; name: string; message: string }

export type Layout = 'single' | 'double' | 'cover'
export type Zoom = number | 'fit' | 'page'
export interface Settings {
  /** Belge açılırken kullanılan yakınlık ve düzen. */
  zoom: Zoom
  layout: Layout
  /** Son dosyaları ve kalınan sayfayı hatırla. */
  remember: boolean
  /** Açılışta son oturumdaki belgeleri aç. */
  reopen: boolean
  /** Eklenen notlarda görünen ad; boşsa yazılmaz. */
  author: string
  autoUpdate: boolean
  /** Not yazarken yazım denetimi. Sözlük bir kez internetten indirilir. */
  spelling: boolean
  /** Form alanlarında daha önce yazılanları öner. */
  formMemory: boolean
  /** Sık kullanılan araçların kimlikleri. */
  favourites: string[]
  /** Sık kullanılan araçlar araç çubuğunun altında da dursun. */
  toolRow: boolean
  /** Saklanan toplu işlem adımları; parola içermez. */
  recipes: { name: string; steps: { tool: string; values: Record<string, string | number | boolean | string[]> }[] }[]
  /** Belgenin ekranda göründüğü renkler; dosyayı değiştirmez. */
  paper: 'normal' | 'night' | 'sepia' | 'contrast' | 'custom'
  paperBack: string
  paperInk: string
}
/** Okuma sırasındaki bir paragraf ya da tablo. */
export interface ReadBlock { rect: Rect; text: string; level: number; rows?: string[][] }
export interface RecentFile { path: string; name: string; page: number }
/** Belge özellikleri. Tarihler ms cinsindendir. `allowed` yalnızca şifreli belgede doludur. */
export interface Properties {
  title: string; author: string; subject: string; keywords: string; creator: string; producer: string
  created: number | null; modified: number | null
  version: string
  tagged: boolean
  allowed: { print: boolean; change: boolean; copy: boolean; note: boolean } | null
}

export interface RecoveryItem { id: string; name: string; path: string | null; savedAt: number }

export type UpdateState =
  | { phase: 'idle' | 'checking' | 'current' | 'unsupported' }
  | { phase: 'downloading'; version: string; notes: string; percent: number }
  | { phase: 'ready' | 'installing' | /** Paket yöneticisiyle kurulmuş; yeni sürümü kullanıcı kurar. */ 'available'; version: string; notes: string; /** Mac'te uygulama yerinde yenilenemiyor; simgeyi kullanıcı sürükler. */ manual?: boolean }
  | { phase: 'error'; message: string }

// --- e-imza

export interface CertInfo {
  name: string
  issuer: string
  validTo: number
  /** Sertifika kendini nitelikli (ETSI QcCompliance) olarak bildiriyor mu. */
  qualified: boolean
  /** Doluysa bu sertifikayla imza atılamaz; nedeni yazar. */
  problem: string | null
}
export interface CardCert extends CertInfo { id: string }
export interface Card {
  library: string
  slot: number
  label: string
  /** 'last': tek deneme hakkı kaldı. */
  pin: 'ok' | 'low' | 'last' | 'locked'
  pinpad: boolean
  certs: CardCert[]
}
export type SignSource =
  | { kind: 'file'; token: string; secret: string }
  | { kind: 'card'; library: string; slot: number; certId: string; secret: string }
export interface SignRequest { page: number; rect: Rect; image: Uint8Array; reason: string; tsa: string; source: SignSource
  /** Belgeyi onaylayan imza: 1 her değişikliği, 2 form ve imza dışındakileri, 3 ayrıca notlar dışındakileri bozucu sayar. 0: sıradan imza. */
  certify?: number }
/** Kullanıcının kendi tanıttığı sertifika. */
export interface TrustedCert { id: string; name: string; issuer: string; validTo: number }

export interface SignatureReport {
  /** SHA-1 ile atılmış; tek başına güvenilir kanıt sayılmaz. */
  weak?: boolean
  /** Onay imzasının izin düzeyi; sıradan imzada 0. */
  certified: number
  /** ok: imza sağlam; broken: belge ya da imza değiştirilmiş; unknown: denetlenemedi */
  state: 'ok' | 'broken' | 'unknown'
  detail: string
  name: string
  issuer: string
  reason: string
  time: number | null
  /** 'unknown-tsa': damga sağlam ama damgalayan kurum tanınmıyor; saati herkes üretmiş olabilir. */
  timeSource: 'timestamp' | 'unknown-tsa' | 'signer' | null
  /** İmzadan sonra eklenenler. none: yok; validation: yalnızca doğrulama verisi; signature: yeni imza; other: başka değişiklik */
  later: 'none' | 'validation' | 'signature' | 'other'
  /** İmza anında sertifika süresi geçerliydi. */
  certInDate: boolean
  /** Sertifika zinciri işletim sisteminin ya da MED-PDF'in tanıdığı bir köke ulaşıyor. */
  trusted: boolean
  /** Sertifika ve üst sertifikaları iptal edilmiş mi. unknown: güvenilir bir bilgi alınamadı. */
  revocation: 'good' | 'revoked' | 'unknown'
  revokedAt: number | null
  /** Geçerlilik, internet olmadan da yalnızca belgedeki verilerle kanıtlanabiliyor. */
  longTerm: boolean
}
/** offline: ağ kullanılmaz; auto: yalnızca tanınan kurumlara sorulur; force: sertifikada yazan adreslere sorulur */
export type RevocationMode = 'offline' | 'auto' | 'force'
/** PDFium'un belgeden okuduğu ham imza. */
export interface RawSignature { byteRange: number[]; contents: Uint8Array; subFilter: string; reason: string; time: string; docMdp: number }
