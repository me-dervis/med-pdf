//! Sayfaların üstüne serilecek katmanı küçük bir PDF olarak hazırlar. Koordinatlar sol üst kökenli ve noktadır.
use crate::belge::{R, Rect, fail};
use crate::tel::Bytes;
use crate::yaz::{Color, Nesneler, Yazi, n, rgb};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt::Write;
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side { Left, Center, Right }
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Item {
    /// `x` ve `y` yazının taban çizgisidir. `width` varsa yazı yatayda bu genişliğe oturtulur (OCR katmanı).
    Text { text: String, x: f64, y: f64, size: f64, color: Option<Color>, opacity: Option<f64>, angle: Option<f64>, align: Option<Side>, #[serde(default)] bold: bool, #[serde(default)] hidden: bool, width: Option<f64> },
    /// `turn`, resmi orta noktası çevresinde döndürür.
    Image { rect: Rect, bytes: Bytes, opacity: Option<f64>, turn: Option<f64> },
    Box { rect: Rect, color: Color, opacity: Option<f64> }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Sheet { pub w: f64, pub h: f64, pub items: Vec<Item> }

/// Belgeye konmuş resim: nesne numarası, göründüğü eni ve boyu. `turn`, resimden hemen önce yazılacak dönüşümdür.
#[derive(Clone, Copy)]
pub struct Konan { pub id: usize, pub w: f64, pub h: f64, pub turn: &'static str }
/// Yan ya da ters çekilmiş fotoğrafın EXIF yönü (1-8); resim yeniden sıkıştırılmadan çizilirken çevrilir.
const TURNS: [&str; 8] = ["", "-1 0 0 1 1 0 cm ", "-1 0 0 -1 1 1 cm ", "1 0 0 -1 0 1 cm ", "0 -1 -1 0 1 1 cm ", "0 -1 1 0 0 1 cm ", "0 1 1 0 0 0 cm ", "0 1 -1 0 1 0 cm "];
fn exif_turn(t: &[u8]) -> Option<usize> {
    let num = |at: usize, n: usize| -> Option<usize> { let s = t.get(at..at.checked_add(n)?)?; let f = |v: usize, x: &u8| v << 8 | *x as usize; Some(if t[0] == b'I' { s.iter().rev().fold(0, f) } else { s.iter().fold(0, f) }) };
    let at = num(4, 4)?;
    let e = (0..num(at, 2)?).map(|k| at + 2 + k * 12).find(|e| num(*e, 2) == Some(0x112))?;
    num(e + 8, 2).filter(|v| (1..=8).contains(v))
}
/// JPEG'in eni, boyu, renk kanalı sayısı, Adobe imi ve EXIF yönü.
pub fn jpeg_size(b: &[u8]) -> Option<(usize, usize, u8, bool, usize)> {
    let (mut p, mut adobe, mut turn) = (2, false, 1);
    if !b.starts_with(&[0xff, 0xd8]) { return None }
    while p + 9 < b.len() {
        if b[p] != 0xff { p += 1; continue }
        let k = b[p + 1];
        if k == 0xff { p += 1; continue }
        if (0xd0..=0xd9).contains(&k) || k == 1 { p += 2; continue }
        let len = u16::from_be_bytes([b[p + 2], b[p + 3]]) as usize;
        if k == 0xee && b.get(p + 4..p + 9) == Some(b"Adobe") { adobe = true }
        if k == 0xe1 && let Some(t) = b.get(p + 4..p + 2 + len).and_then(|s| s.strip_prefix(b"Exif\0\0")) { turn = exif_turn(t).unwrap_or(turn) }
        if (0xc0..=0xcf).contains(&k) && ![0xc4, 0xc8, 0xcc].contains(&k) { let u = |i: usize| u16::from_be_bytes([b[p + i], b[p + i + 1]]) as usize; let (h, w) = (u(5), u(7)); return (w > 0 && h > 0).then_some((w, h, b[p + 9], adobe, turn)) }
        p += 2 + len.max(2);
    }
    None
}
/// Resmi belgeye koyar. JPEG yeniden sıkıştırılmaz; PNG'nin saydamlığı korunur.
pub fn embed(o: &mut Nesneler, b: &[u8]) -> R<Konan> {
    let bad = || fail("Resim okunamadı.");
    if b.starts_with(&[0x89, 0x50]) {
        let mut d = png::Decoder::new(std::io::Cursor::new(b));
        d.set_transformations(png::Transformations::normalize_to_color8());
        let Ok(mut r) = d.read_info() else { return bad() };
        let Some(size) = r.output_buffer_size().filter(|s| *s < 1 << 30) else { return bad() };
        let mut px = vec![0; size];
        let Ok(i) = r.next_frame(&mut px) else { return bad() };
        px.truncate(i.buffer_size());
        let (colors, alpha) = match i.color_type { png::ColorType::Grayscale => (1, false), png::ColorType::GrayscaleAlpha => (1, true), png::ColorType::Rgba => (3, true), _ => (3, false) };
        let step = colors + alpha as usize;
        let mask: Vec<u8> = if alpha { px.iter().skip(colors).step_by(step).copied().collect() } else { vec![] };
        let body: Vec<u8> = if alpha { px.chunks_exact(step).flat_map(|p| &p[..colors]).copied().collect() } else { px };
        let head = format!("/Type/XObject/Subtype/Image/BitsPerComponent 8/Width {}/Height {}", i.width, i.height);
        let soft = if mask.iter().any(|v| *v != 255) { format!("/SMask {} 0 R", o.packed(&format!("{head}/ColorSpace/DeviceGray"), &mask)) } else { String::new() };
        let id = o.packed(&format!("{head}/ColorSpace/Device{}{soft}", if colors == 1 { "Gray" } else { "RGB" }), &body);
        return Ok(Konan { id, w: i.width as f64, h: i.height as f64, turn: "" })
    }
    let Some((w, h, k, adobe, turn)) = jpeg_size(b) else { return bad() };
    let space = match k { 1 => "Gray", 3 => "RGB", 4 => "CMYK", _ => return bad() };
    let id = o.stream(&format!("/Type/XObject/Subtype/Image/BitsPerComponent 8/Width {w}/Height {h}/ColorSpace/Device{space}/Filter/DCTDecode{}", if k == 4 && adobe { "/Decode[1 0 1 0 1 0 1 0]" } else { "" }), b);
    let (w, h) = if turn > 4 { (h, w) } else { (w, h) };
    Ok(Konan { id, w: w as f64, h: h as f64, turn: TURNS[turn - 1] })
}
/// Sayfaları biriktirip belgeyi kurar. `pages`: en, boy, kaynaklar ve içerik nesnesi.
pub struct Defter { pub o: Nesneler, pub pages: Vec<(f64, f64, String, usize)> }
impl Defter {
    pub fn new() -> Defter { Defter { o: Nesneler::default(), pages: vec![] } }
    pub fn page(&mut self, w: f64, h: f64, res: String, ops: &str) { let c = self.o.packed("", ops.as_bytes()); self.pages.push((w, h, res, c)) }
    pub fn file(mut self) -> Vec<u8> {
        let tree = self.o.len() + self.pages.len() + 1;
        let kids: String = self.pages.iter().map(|(w, h, res, c)| format!("{} 0 R ", self.o.add(format!("<</Type/Page/Parent {tree} 0 R/MediaBox[0 0 {} {}]/Resources<<{res}>>/Contents {c} 0 R>>", n(*w), n(*h))))).collect();
        self.o.add(format!("<</Type/Pages/Count {}/Kids[{kids}]>>", self.pages.len()));
        let root = self.o.add(format!("<</Type/Catalog/Pages {tree} 0 R>>"));
        self.o.file(root)
    }
}
impl Default for Defter { fn default() -> Self { Self::new() } }

pub fn overlay(sheets: &[Sheet]) -> R<Vec<u8>> {
    let mut b = Defter::new();
    let fonts = [Yazi::new(false), Yazi::new(true)];
    let mut images: HashMap<Vec<u8>, Konan> = HashMap::new();
    struct Page { w: f64, h: f64, ops: String, pics: Vec<usize>, veils: Vec<String> }
    let mut pages = vec![];
    for s in sheets {
        let mut p = Page { w: s.w, h: s.h, ops: String::new(), pics: vec![], veils: vec![] };
        for i in &s.items {
            let veil = |p: &mut Page, a: Option<f64>| -> String { let a = a.unwrap_or(1.0); if a >= 1.0 { return String::new() } let v = n(a); let k = p.veils.iter().position(|x| *x == v).unwrap_or_else(|| { p.veils.push(v); p.veils.len() - 1 }); format!("/G{k} gs ") };
            match i {
                Item::Box { rect: r, color, opacity } => { let g = veil(&mut p, *opacity); let _ = writeln!(p.ops, "q {g}{}{} {} {} {} re f Q", rgb(*color, "rg"), n(r.x), n(s.h - r.y - r.h), n(r.w), n(r.h)); }
                Item::Image { rect: r, bytes, opacity, turn } => {
                    let img = match images.get(&bytes.0) { Some(i) => *i, None => { let i = embed(&mut b.o, &bytes.0)?; images.insert(bytes.0.clone(), i); i } };
                    let (sin, cos) = turn.unwrap_or(0.0).to_radians().sin_cos();
                    let (cx, cy, dx, dy) = (r.x + r.w / 2.0, s.h - r.y - r.h / 2.0, -r.w / 2.0, -r.h / 2.0);
                    let g = veil(&mut p, *opacity);
                    let _ = writeln!(p.ops, "q {g}{} {} {} {} {} {} cm {}/I{} Do Q", n(r.w * cos), n(r.w * sin), n(-r.h * sin), n(r.h * cos), n(cx + dx * cos - dy * sin), n(cy + dx * sin + dy * cos), img.turn, img.id);
                    if !p.pics.contains(&img.id) { p.pics.push(img.id) }
                }
                Item::Text { text, x, y, size, color, opacity, angle, align, bold, hidden, width } => {
                    let f = &fonts[*bold as usize];
                    // Görünmez katmanda yazı tipinde bulunmayan bir işaret bütün sayfayı düşürmemeli.
                    let t: String = if *hidden { text.nfc().filter(|c| f.has(*c)).collect() } else { f.clean(text)? };
                    if t.is_empty() { continue }
                    let natural = f.width(&t, *size);
                    let (sin, cos) = angle.unwrap_or(0.0).to_radians().sin_cos();
                    let shift = match align { Some(Side::Center) => natural / 2.0, Some(Side::Right) => natural, _ => 0.0 };
                    let g = veil(&mut p, *opacity);
                    let squeeze = match width { Some(w) if *w != 0.0 && natural > 0.0 => format!("{} Tz ", n(100.0 * w / natural)), _ => String::new() };
                    let _ = write!(p.ops, "q {g}BT {}/F{} {} Tf {squeeze}{}{} TL {} {} {} {} {} {} Tm ", rgb(color.unwrap_or([0; 3]), "rg"), *bold as u8, n(*size), if *hidden { "3 Tr " } else { "" }, n(*size), n(cos), n(sin), n(-sin), n(cos), n(x - shift * cos), n(s.h - y - shift * sin));
                    for (k, l) in t.split('\n').enumerate() { let _ = write!(p.ops, "{}<{}> Tj ", if k > 0 { "T* " } else { "" }, f.hex(l)); }
                    p.ops += "ET Q\n";
                }
            }
        }
        pages.push(p);
    }
    let mut res = String::new();
    for (k, f) in fonts.iter().enumerate() { if let Some(id) = f.embed(&mut b.o)? { let _ = write!(res, "/F{k} {id} 0 R"); } }
    for p in pages {
        let pics: String = p.pics.iter().map(|i| format!("/I{i} {i} 0 R")).collect();
        let veils: String = p.veils.iter().enumerate().map(|(i, v)| format!("/G{i}<</ca {v}/CA {v}>>")).collect();
        b.page(p.w, p.h, format!("/Font<<{res}>>/XObject<<{pics}>>/ExtGState<<{veils}>>"), &p.ops);
    }
    Ok(b.file())
}
#[cfg(test)]
mod tests {
    use super::*;
    /// 4x2 noktalık, yönü yazılı JPEG başlığı.
    fn photo(turn: u8, little: bool) -> Vec<u8> {
        let tiff: Vec<u8> = if little { [b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".as_slice(), &[turn, 0, 0, 0, 0, 0, 0, 0]].concat() } else { [b"MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01".as_slice(), &[0, turn, 0, 0, 0, 0, 0, 0]].concat() };
        [b"\xff\xd8\xff\xe1".as_slice(), &(tiff.len() as u16 + 8).to_be_bytes(), b"Exif\0\0", &tiff, b"\xff\xc0\0\x11\x08\0\x02\0\x04\x03\0\0\0\0\0"].concat()
    }
    #[test]
    fn sideways_photo_turns_without_recompressing() {
        for little in [true, false] { for turn in 1..=8 {
            let (mut o, b) = (Nesneler::default(), photo(turn, little));
            let k = embed(&mut o, &b).ok().unwrap();
            assert_eq!((k.w, k.h), if turn > 4 { (2.0, 4.0) } else { (4.0, 2.0) }, "{turn}");
            assert_eq!(k.turn, TURNS[turn as usize - 1]);
            // Fotoğrafın baytları olduğu gibi durur.
            assert!(o.into_list().iter().any(|x| x.1.windows(b.len()).any(|w| w == b)));
        } }
        assert_eq!(jpeg_size(&photo(9, true)).unwrap().4, 1);
        assert_eq!(jpeg_size(&[b"\xff\xd8\xff\xe1\0\x0aExif\0\0II".as_slice(), &photo(1, true)[2..]].concat()).unwrap().4, 1);
    }
}
