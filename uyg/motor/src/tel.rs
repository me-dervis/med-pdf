//! Pencereden gelen düzenleme istekleri.
use crate::belge::Rect;
use crate::sekil::Point;
use crate::yaz::Color;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use std::cell::RefCell;
use std::sync::Arc;

/// Süreçler arası iletide baytların durduğu yer: gelenler ve gidenler.
type Parts = (Vec<Option<Vec<u8>>>, Vec<Arc<Vec<u8>>>);
thread_local! { static PARTS: RefCell<Option<Parts>> = const { RefCell::new(None) }; }
/// `f` içinde baytlar JSON'a yazılmaz; `{"$b": sıra}` ile ek olarak alınır ve verilir.
pub fn with_parts<T>(parts: Vec<Vec<u8>>, f: impl FnOnce() -> T) -> (T, Vec<Arc<Vec<u8>>>) {
    PARTS.set(Some((parts.into_iter().map(Some).collect(), vec![])));
    let r = f();
    (r, PARTS.take().unwrap_or_default().1)
}
/// Büyük yanıt: baytlar kopyalanmadan ek olur.
pub fn part(b: impl Into<Arc<Vec<u8>>>) -> serde_json::Value {
    let b = b.into();
    match PARTS.with_borrow_mut(|p| p.as_mut().map(|p| { p.1.push(b.clone()); p.1.len() - 1 })) { Some(i) => serde_json::json!({ "$b": i }), None => STANDARD.encode(&b[..]).into() }
}
/// Dosya baytları: süreçler arası iletide ek, öteki yazılı biçimlerde base64.
#[derive(Clone, Default, PartialEq)]
pub struct Bytes(pub Vec<u8>);
impl Serialize for Bytes {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let at = PARTS.with_borrow_mut(|p| p.as_mut().map(|p| { p.1.push(Arc::new(self.0.clone())); p.1.len() - 1 }));
        match at { Some(i) => { use serde::ser::SerializeMap; let mut m = s.serialize_map(Some(1))?; m.serialize_entry("$b", &i)?; m.end() } None => s.serialize_str(&STANDARD.encode(&self.0)) }
    }
}
impl<'de> Deserialize<'de> for Bytes {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> de::Visitor<'de> for V {
            type Value = Bytes;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("bayt") }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Bytes, E> { STANDARD.decode(v).map(Bytes).map_err(E::custom) }
            fn visit_map<A: de::MapAccess<'de>>(self, mut a: A) -> Result<Bytes, A::Error> {
                let (_, i): (String, usize) = a.next_entry()?.ok_or_else(|| de::Error::custom("bayt"))?;
                PARTS.with_borrow_mut(|p| p.as_mut()?.0.get_mut(i)?.take()).map(Bytes).ok_or_else(|| de::Error::custom("bayt eki yok"))
            }
        }
        d.deserialize_any(V)
    }
}
#[derive(Clone, Deserialize)]
pub struct NewNote { pub page: usize, pub color: Color, #[serde(flatten)] pub shape: Shape }
#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Shape {
    Highlight { rects: Vec<Rect> }, Underline { rects: Vec<Rect> }, Strikeout { rects: Vec<Rect> },
    Ink { strokes: Vec<Vec<Point>>, width: f64 },
    Line { from: Point, to: Point, width: f64, text: Option<String> }, Arrow { from: Point, to: Point, width: f64, text: Option<String> },
    Polygon { points: Vec<Point>, width: f64, text: Option<String> }, Polyline { points: Vec<Point>, width: f64, text: Option<String> }, Cloud { points: Vec<Point>, width: f64, text: Option<String> },
    Cross { x: f64, y: f64, size: f64 }, Check { x: f64, y: f64, size: f64 }, Dot { x: f64, y: f64, size: f64 },
    Ring { #[serde(flatten)] rect: Rect, width: f64 }, Rect { #[serde(flatten)] rect: Rect, width: f64 }, Oval { #[serde(flatten)] rect: Rect, width: f64 },
    Caret { x: f64, y: f64, h: f64, text: String },
    /// Üstü çizilen yazı ile yerine geçecek metin; tek bir düzeltme sayılır.
    Replace { rects: Vec<Rect>, text: String },
    Comment { x: f64, y: f64, text: String },
    /// `boxed` çerçeveli metin yorumudur; `tip` varsa kutudan o noktaya ok çıkar.
    Text { x: f64, y: f64, width: f64, text: String, size: f64, #[serde(default)] boxed: bool, tip: Option<Point> },
    Stamp { x: f64, y: f64, text: String },
}
#[derive(Clone, Deserialize)]
pub struct File { pub name: String, pub bytes: Bytes }
#[derive(Clone, Deserialize)]
#[serde(untagged)]
pub enum Value { Mark(bool), Text(String), List(Vec<String>) }
#[derive(Clone, Deserialize)]
pub struct Fill { pub name: String, pub value: Value }
#[derive(Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Edit {
    Notes { notes: Vec<NewNote>, #[serde(default)] author: String },
    Reply { page: usize, index: i32, text: String, #[serde(default)] author: String },
    /// Görünümü olmayan (dışarıdan alınmış) notları çizer.
    Dress,
    /// Adı tutan alanları doldurur; salt okunur ve değeri uymayan alanlar atlanır.
    FormData { values: Vec<Fill> },
    NoteText { page: usize, index: i32, text: String }, NoteMove { page: usize, index: i32, x: f64, y: f64 }, NoteDelete { page: usize, index: i32 },
    /// Silgi yalnızca serbest çizimlere işler.
    Erase { page: usize, paths: Vec<Vec<Point>>, radius: f64 },
    AttachNote { page: usize, x: f64, y: f64, color: Color, #[serde(default)] author: String, file: Option<File> },
    Field { page: usize, index: i32, value: Value },
    Rotate { pages: Vec<usize>, by: i32 }, Delete { pages: Vec<usize> }, Move { from: usize, to: usize }, Insert { bytes: Bytes, at: usize },
    Attach { name: String, bytes: Bytes }, Detach { key: String }, Stamp { page: usize, rect: Rect, image: Bytes },
    Blank { at: i64, w: f64, h: f64 },
    /// `pdf` içindeki `source` sayfasını, ekranda görünen `page` sayfasının tamamına serer.
    Overlay { pdf: Bytes, tag: String, under: bool, pages: Vec<Lay> },
    RemoveOverlay { tag: String, pages: Vec<usize>, #[serde(default)] quiet: bool },
    /// İkisi de yoksa kırpma kaldırılır.
    Crop { pages: Vec<usize>, rect: Option<Rect>, margins: Option<Margins> },
    Box { r#box: PageBox, pages: Vec<usize>, inset: f64 },
    Links { items: Vec<NewLink> }, Unlink { pages: Vec<usize> }, Bookmark(BookmarkEdit), Meta { values: std::collections::BTreeMap<String, String> },
    Redact { items: Vec<Area> }, Shrink { dpi: f64, quality: u32 }, Flatten { pages: Vec<usize> },
    /// Sayfanın içeriğini merkezi çevresinde döndürür; `angle`, saat yönünün tersine olan ve düzeltilecek eğikliktir (derece).
    Straighten { page: usize, angle: f64 },
    /// Taranmış sayfanın zeminini beyazlatır; sayfa tek bir görüntü olur.
    CleanScan { pages: Vec<usize>, mode: Tone }, RemoveObject { page: usize, index: i32 },
    /// Noktadaki satırın yazısı; boşsa satır silinir. `fit`: uzun yazı eski genişliğe sığdırılır.
    ReplaceText { page: usize, x: f64, y: f64, text: String, size: f64, color: Color, #[serde(default)] fit: bool },
    RemoveAt { page: usize, x: f64, y: f64, only: Only }, MoveAt { page: usize, x: f64, y: f64, dx: f64, dy: f64, scale: f64, angle: f64 },
    /// Düzenleme kipindeki kutu; `guard`, kutunun hâlâ aynı yerde olduğunu doğrular. `force`: sayfada korunamayan bir ayrıntı olsa da uygulanır.
    Block { page: usize, block: usize, guard: String, change: BlockChange, #[serde(default)] force: bool },
    /// Taranmış sayfanın tanınan yazıları gerçek yazı olur; görüntüden silinir. `picture`: yazıları önceden silinmiş sayfa; yoksa motor kendi hazırlar. `read`: `words` ile `rules` yerine, sırası gelince açılan `LiftPage` metni.
    Lift { page: usize, dpi: f64, #[serde(default)] words: Vec<LiftWord>, picture: Option<Bytes>, #[serde(default)] rules: Vec<LiftRule>, #[serde(default)] read: Option<Bytes> },
    AddText { page: usize, x: f64, y: f64, width: f64, lines: Vec<Vec<EditRun>>, align: Align, #[serde(default)] force: bool },
    /// Tek adımda geri alınan birden çok değişiklik.
    Many { edits: Vec<Edit> },
}
#[derive(Clone, Deserialize)]
pub struct Lay { pub page: usize, pub source: usize }
#[derive(Clone, Deserialize)]
pub struct Area { pub page: usize, pub rect: Rect }
#[derive(Clone, Copy, Deserialize)]
pub struct Margins { pub left: f64, pub top: f64, pub right: f64, pub bottom: f64 }
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageBox { Trim, Bleed, Art }
#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone { Color, Gray, Bw }
#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Only { Any, Image }
#[derive(Clone, Deserialize)]
pub struct NewLink { pub page: usize, pub rect: Rect, pub uri: Option<String>, pub target: Option<usize> }
#[derive(Clone, Deserialize)]
pub struct NewBookmark { pub title: String, pub page: usize, pub y: Option<f64>, #[serde(default)] pub parent: Vec<usize> }
/// `path`: kökten başlayarak kardeşler arasındaki sıra.
#[derive(Clone, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum BookmarkEdit { Add { items: Vec<NewBookmark> }, Rename { path: Vec<usize>, title: String }, Aim { path: Vec<usize>, page: usize, y: f64 }, Delete { path: Vec<usize> } }

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Align { Left, Center, Right, Justify }
/// `source`: yazı tipi belgeden alınan parçanın numarası. `family` doluysa bilgisayardaki o yazı tipi kullanılır. `near`: ekranda görünen en yakın aile.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct RunStyle {
    pub source: i64, pub family: Option<String>, pub near: String, pub size: f64, pub color: Color, pub bold: bool, pub italic: bool, pub stretch: f64, pub track: f64,
    /// Üst ve alt simgenin satırdan yüksekliği.
    #[serde(skip_serializing_if = "Option::is_none")] pub rise: Option<f64>,
    /// Hangi harf olduğu dosyada yazmayan işaretlerin ekrandaki yazı tipi.
    #[serde(skip_serializing_if = "Option::is_none")] pub drawn: Option<String>
}
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct EditRun { pub text: String, pub style: RunStyle }
/// `soft`: satır, yazı sığmadığı için bitmiştir; paragraf sonraki satırda sürer. `hang`: madde işaretinden sonraki yazının işarete uzaklığı; alt satırlar buradan başlar.
#[derive(Clone, Serialize)]
pub struct EditLine { pub runs: Vec<EditRun>, pub rect: Rect, pub base: f64, pub soft: bool, #[serde(skip_serializing_if = "Option::is_none")] pub hang: Option<f64> }
#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind { Text, Image }
/// `room`: tek satırlık yazının alt satıra geçmeden uzayabileceği genişlik.
#[derive(Clone, Serialize)]
pub struct EditBlock { pub index: usize, pub guard: String, pub kind: BlockKind, pub rect: Rect, pub angle: f64, pub lines: Vec<EditLine>, pub align: Align, pub pitch: f64, pub fonts: Vec<String>, pub nested: bool, #[serde(skip_serializing_if = "Option::is_none")] pub room: Option<f64> }
#[derive(Serialize)]
pub struct Glyphs { pub family: String, pub data: Bytes }
/// `scanned`: yazıları resim ya da çizim olarak duran sayfa. `glyphs`: `RunStyle.drawn` adıyla kullanılan yazı tipleri.
#[derive(Serialize)]
pub struct EditPage { pub blocks: Vec<EditBlock>, pub scanned: bool, pub families: Vec<String>, #[serde(skip_serializing_if = "Vec::is_empty")] pub glyphs: Vec<Glyphs> }
/// `from`: satırın özgün sırası. `same`: satır hiç değişmedi, yalnızca yeri kayabilir. `soft`: paragraf sonraki satırda sürüyor.
#[derive(Clone, Deserialize)]
pub struct OutLine { pub from: Option<usize>, pub same: bool, pub runs: Vec<EditRun>, pub soft: Option<bool> }
#[derive(Clone, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum BlockChange {
    /// `spread`: satır aralığının çarpanı.
    Text { lines: Vec<OutLine>, align: Align, spread: f64, x: Option<f64>, width: Option<f64> },
    Move { dx: f64, dy: f64 }, Fit { rect: Rect }, Turn { by: f64 }, Flip { axis: Axis }, Order { to: Side }, Delete,
}
#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis { X, Y }
#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side { Front, Back }
/// `ink`: sözcüğün görüntüde kapladığı yer.
#[derive(Clone, Serialize, Deserialize)]
pub struct LiftWord { pub text: String, pub x: f64, pub base: f64, pub ink: Rect, pub size: f64, pub stretch: f64, pub bold: bool, pub italic: bool, pub color: Color, pub family: String }
/// Taranmış görüntüdeki tablo çizgisi: `at` yeri, `a` ile `b` iki ucu.
#[derive(Clone, Serialize, Deserialize)]
pub struct LiftRule { pub down: bool, pub at: f64, pub a: f64, pub b: f64, pub thick: f64, pub color: Color }
/// Tanıma sürecinin hazırladığı sayfa; öteki alanlarına burada bakılmaz.
#[derive(Deserialize)]
pub struct LiftPage { pub words: Vec<LiftWord>, #[serde(default)] pub rules: Vec<LiftRule> }
/// Tıklanan yazı satırı.
#[derive(Clone, Serialize)]
pub struct TextLine { pub text: String, pub size: f64, pub color: Color, pub rect: Rect, pub bold: bool }
#[derive(Clone, Serialize)]
pub struct PageLink { pub rect: Rect, pub page: Option<usize>, pub uri: Option<String> }
#[derive(Clone, Serialize)]
pub struct WebLink { pub page: usize, pub rect: Rect, pub uri: String }
