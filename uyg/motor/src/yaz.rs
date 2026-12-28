//! Küçük PDF yazıcısı: not ve form görünümleri. PDFium'un kendi yazı tipinde ğ, ş, ı ve İ yoktur; yazılar gömülen Arimo ile çizilir.
use crate::belge::{R, Rect, fail};
use crate::sekil::{self, Point, Seg};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fmt::Write;
use subsetter::GlyphRemapper;
use ttf_parser::Face;
use unicode_normalization::UnicodeNormalization;

pub type Color = [u32; 3];
pub const PAPER: Color = [255, 251, 224];
const LINE: f64 = 1.2;
const PAD: f64 = 3.0;
pub static REGULAR: &[u8] = include_bytes!("../fonts/Arimo-Regular.ttf");
pub static BOLD: &[u8] = include_bytes!("../fonts/Arimo-Bold.ttf");

/// Nesneleri sırayla biriktirir; ilk eklenen 1 numaradır.
#[derive(Default)]
pub struct Nesneler(Vec<Vec<u8>>, usize);
impl Nesneler {
    /// Var olan bir belgenin `last` numaralı nesnesinden sonrasına eklenecekler.
    pub fn after(last: usize) -> Nesneler { Nesneler(vec![], last) }
    pub fn add(&mut self, b: impl Into<Vec<u8>>) -> usize { self.0.push(b.into()); self.len() }
    /// Numaraları ve içerikleri.
    pub fn into_list(self) -> Vec<(usize, Vec<u8>)> { self.0.into_iter().enumerate().map(|(i, b)| (self.1 + i + 1, b)).collect() }
    pub fn stream(&mut self, dict: &str, data: &[u8]) -> usize {
        let mut b = format!("<<{dict}/Length {}>>stream\n", data.len()).into_bytes();
        b.extend_from_slice(data);
        b.extend_from_slice(b"\nendstream");
        self.add(b)
    }
    pub fn len(&self) -> usize { self.1 + self.0.len() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
    /// Sıkıştırılmış akış.
    pub fn packed(&mut self, dict: &str, data: &[u8]) -> usize {
        use std::io::Write;
        let mut z = flate2::write::ZlibEncoder::new(vec![], flate2::Compression::default());
        let _ = z.write_all(data);
        self.stream(&format!("{dict}/Filter/FlateDecode"), &z.finish().unwrap_or_default())
    }
    pub fn file(self, root: usize) -> Vec<u8> {
        let mut o = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n".to_vec();
        let mut at = vec![];
        for (i, b) in self.0.iter().enumerate() { at.push(o.len()); o.extend(format!("{} 0 obj\n", i + 1).bytes()); o.extend(b); o.extend(b"\nendobj\n") }
        let start = o.len();
        o.extend(format!("xref\n0 {}\n0000000000 65535 f \n", at.len() + 1).bytes());
        for p in &at { o.extend(format!("{p:010} 00000 n \n").bytes()) }
        o.extend(format!("trailer<</Size {}/Root {root} 0 R>>\nstartxref\n{start}\n%%EOF", at.len() + 1).bytes());
        o
    }
}

/// Belgeye yalnızca kullanılan harfleriyle gömülecek yazı tipi.
pub struct Yazi { data: &'static [u8], face: Face<'static>, em: f64, used: RefCell<(GlyphRemapper, BTreeMap<u16, (char, f64)>)> }
impl Yazi {
    pub fn new(heavy: bool) -> Yazi {
        let data = if heavy { BOLD } else { REGULAR };
        let face = Face::parse(data, 0).expect("gömülü yazı tipi");
        Yazi { data, em: face.units_per_em() as f64, face, used: RefCell::new((GlyphRemapper::new(), BTreeMap::new())) }
    }
    pub fn has(&self, c: char) -> bool { self.face.glyph_index(c).is_some() }
    fn advance(&self, c: char) -> f64 { self.face.glyph_index(c).and_then(|g| self.face.glyph_hor_advance(g)).unwrap_or(0) as f64 / self.em }
    pub fn width(&self, t: &str, size: f64) -> f64 { t.chars().map(|c| self.advance(c)).sum::<f64>() * size }
    /// Yazılamayan harf varsa söyler; sessizce atlamaz.
    pub fn clean(&self, t: &str) -> R<String> {
        let t: String = t.nfc().collect::<String>().replace("\r\n", "\n").replace('\r', "\n").replace('\t', "    ");
        let mut missing: Vec<char> = vec![];
        for c in t.chars() { if c != '\n' && !self.has(c) && !missing.contains(&c) { missing.push(c) } }
        if missing.is_empty() { return Ok(t) }
        fail(format!("Şu karakterler henüz yazılamıyor: {}", missing.iter().take(8).map(char::to_string).collect::<Vec<_>>().join(" ")))
    }
    pub fn hex(&self, t: &str) -> String {
        let mut u = self.used.borrow_mut();
        t.chars().fold(String::new(), |mut s, c| { let g = u.0.remap(self.face.glyph_index(c).map_or(0, |g| g.0)); u.1.entry(g).or_insert((c, self.advance(c))); let _ = write!(s, "{g:04x}"); s })
    }
    /// Satırları genişliğe sığdırır; sığmayan sözcük harf harf bölünür.
    pub fn fold(&self, text: &str, size: f64, width: f64) -> Vec<String> {
        let fits = |s: &str| self.width(s, size) <= width;
        let mut out = vec![];
        for row in text.split('\n') {
            let mut line = String::new();
            for word in row.split_inclusive(' ') {
                if fits(format!("{line}{word}").trim_end()) { line += word; continue }
                if !line.is_empty() { out.push(line.trim_end().to_string()) }
                line.clear();
                for c in word.chars() { if !line.is_empty() && !fits(&format!("{line}{c}")) { out.push(std::mem::take(&mut line)) } line.push(c) }
            }
            out.push(line.trim_end().to_string());
        }
        out
    }
    /// Yazı tipinin nesneleri; hiç kullanılmadıysa boş.
    pub fn embed(&self, o: &mut Nesneler) -> R<Option<usize>> {
        let u = self.used.borrow();
        if u.1.is_empty() { return Ok(None) }
        let Ok(data) = subsetter::subset(self.data, 0, &u.0) else { return fail("Yazı tipi hazırlanamadı.") };
        let k = |v: i16| v as f64 * 1000.0 / self.em;
        let b = self.face.global_bounding_box();
        let file = o.stream(&format!("/Length1 {}", data.len()), &data);
        let name = "MEDPDF+Arimo";
        let desc = o.add(format!("<</Type/FontDescriptor/FontName/{name}/Flags 4/FontBBox[{} {} {} {}]/ItalicAngle 0/Ascent {}/Descent {}/CapHeight {}/StemV 80/FontFile2 {file} 0 R>>", k(b.x_min), k(b.y_min), k(b.x_max), k(b.y_max), k(self.face.ascender()), k(self.face.descender()), k(self.face.capital_height().unwrap_or(self.face.ascender()))));
        let widths: String = u.1.iter().map(|(g, (_, w))| format!("{g}[{}]", n(w * 1000.0))).collect();
        let cid = o.add(format!("<</Type/Font/Subtype/CIDFontType2/BaseFont/{name}/CIDToGIDMap/Identity/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor {desc} 0 R/DW 0/W[{widths}]>>"));
        let mut map = String::from("/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo <</Registry(Adobe)/Ordering(UCS)/Supplement 0>> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000><ffff> endcodespacerange\n");
        let list: Vec<_> = u.1.iter().collect();
        for part in list.chunks(100) {
            let _ = writeln!(map, "{} beginbfchar", part.len());
            for (g, (c, _)) in part { let mut b = [0; 2]; let _ = writeln!(map, "<{g:04x}><{}>", c.encode_utf16(&mut b).iter().map(|x| format!("{x:04x}")).collect::<String>()); }
            map += "endbfchar\n";
        }
        map += "endcmap CMapName currentdict /CMap defineresource pop end end";
        let map = o.stream("", map.as_bytes());
        Ok(Some(o.add(format!("<</Type/Font/Subtype/Type0/BaseFont/{name}/Encoding/Identity-H/DescendantFonts[{cid} 0 R]/ToUnicode {map} 0 R>>"))))
    }
}
/// PDF'e yazılacak sayı.
pub fn n(v: f64) -> String { let s = format!("{v:.5}"); let s = s.trim_end_matches('0').trim_end_matches('.'); if s == "-0" || s.is_empty() { "0".into() } else { s.into() } }
pub fn rgb(c: Color, op: &str) -> String { format!("{} {} {} {op} ", n(c[0] as f64 / 255.0), n(c[1] as f64 / 255.0), n(c[2] as f64 / 255.0)) }

pub struct Part { pub d: Vec<Seg>, pub color: Color, pub pen: Option<f64>, pub fill: Option<Color> }
/// Tek sayfalık çizim. Sol alt köşe başlangıçtır.
pub struct Cizim<'a> { pub w: f64, pub h: f64, pub ops: String, pub font: Option<&'a Yazi>, /// Dolgunun saydamlığı kullanıldı mı?
    pub veil: Option<f64> }
impl<'a> Cizim<'a> {
    pub fn new(w: f64, h: f64, font: Option<&'a Yazi>) -> Self { Cizim { w, h, ops: String::new(), font, veil: None } }
    pub fn parts(&mut self, area: Rect, parts: &[Part]) {
        let o = &mut self.ops;
        *o += "1 j ";
        for p in parts {
            let _ = write!(o, "q 1 0 0 -1 {} {} cm ", n(-area.x), n(area.h + area.y));
            if let Some(f) = p.fill { *o += &rgb(f, "rg") }
            if let Some(w) = p.pen { *o += &rgb(p.color, "RG"); let _ = write!(o, "{} w 1 J ", n(w)); }
            let xy = |q: Point| format!("{} {} ", n(q[0]), n(q[1]));
            for s in &p.d { match *s { Seg::M(a) => { *o += &xy(a); *o += "m " } Seg::L(a) => { *o += &xy(a); *o += "l " } Seg::C(a, b, c) => { *o += &xy(a); *o += &xy(b); *o += &xy(c); *o += "c " } Seg::Z => *o += "h " } }
            *o += match (p.fill.is_some(), p.pen.is_some()) { (true, true) => "B Q\n", (true, false) => "f Q\n", _ => "S Q\n" };
        }
    }
    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64, fill: Option<Color>, border: Option<(Color, f64)>) {
        let o = &mut self.ops;
        *o += "q ";
        if self.veil.is_some() { *o += "/G0 gs " }
        if let Some(c) = fill { *o += &rgb(c, "rg") }
        if let Some((c, w)) = border { *o += &rgb(c, "RG"); let _ = write!(o, "{} w ", n(w)); }
        let _ = write!(o, "{} {} {} {} re {} Q\n", n(x), n(y), n(w), n(h), match (fill, border) { (Some(_), Some(_)) => "B", (Some(_), None) => "f", _ => "S" });
    }
    pub fn text(&mut self, t: &str, x: f64, y: f64, size: f64, color: Color) {
        if t.is_empty() { return }
        let hex = self.font.unwrap().hex(t);
        let _ = write!(self.ops, "q BT {}/F0 {} Tf 1 0 0 1 {} {} Tm <{hex}> Tj ET Q\n", rgb(color, "rg"), n(size), n(x), n(y));
    }
    /// PDFium, sayfayı görünüme çevirirken kaynakları yalnızca `EPDFWRAP` adıyla bağlar; içerik bu yüzden o addaki nesneye konur. `bw`, `bh`: sayfanın döndürülmemiş haline göre kutu.
    pub fn wrap(self, bw: f64, bh: f64, rotate: i32) -> R<Vec<u8>> {
        let mut o = Nesneler::default();
        let mut res = String::new();
        if let Some(f) = self.font.map(|f| f.embed(&mut o)).transpose()?.flatten() { let _ = write!(res, "/Font<</F0 {f} 0 R>>"); }
        if let Some(a) = self.veil { let _ = write!(res, "/ExtGState<</G0<</ca {}>>>>", n(a)); }
        let turn = match rotate { 90 => [0.0, 1.0, -1.0, 0.0, bw, 0.0], 180 => [-1.0, 0.0, 0.0, -1.0, bw, bh], 270 => [0.0, -1.0, 1.0, 0.0, 0.0, bh], _ => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0] };
        let inner = o.stream(&format!("/Type/XObject/Subtype/Form/BBox[0 0 {} {}]/Matrix[{}]/Resources<<{res}>>", n(self.w), n(self.h), turn.map(n).join(" ")), self.ops.as_bytes());
        let content = o.stream("", b"/EPDFWRAP Do");
        let at = o.0.len();
        o.add(format!("<</Type/Page/Parent {} 0 R/MediaBox[0 0 {} {}]/Resources<</XObject<</EPDFWRAP {inner} 0 R>>>>/Contents {content} 0 R>>", at + 2, n(bw), n(bh)));
        o.add(format!("<</Type/Pages/Count 1/Kids[{} 0 R]>>", at + 1));
        let root = o.add(format!("<</Type/Catalog/Pages {} 0 R>>", at + 2));
        Ok(o.file(root))
    }
    fn turned(self, rotate: i32) -> R<Vec<u8>> { let (w, h) = (self.w, self.h); if rotate % 180 != 0 { self.wrap(h, w, rotate) } else { self.wrap(w, h, rotate) } }
}

/// Şekilleri, sayfada görünen `area` dikdörtgenine çizer.
pub fn drawing(area: Rect, parts: &[Part], rotate: i32) -> R<Vec<u8>> { let mut c = Cizim::new(area.w, area.h, None); c.parts(area, parts); c.turned(rotate) }

/// `area` ve `line`, kutunun sol üst köşesine göredir; ok yoksa `area` kutunun kendisidir.
pub struct TextLook { pub w: f64, pub h: f64, pub area: Rect, pub line: Option<[Point; 2]> }
/// Metin kutusu. Genişlik en çok `width` olur; kutu yazıya göre daralır ve uzar. `frame`: çerçeveli; içi doluysa okun ucu.
pub fn text_box(raw: &str, size: f64, color: Color, width: f64, rotate: i32, frame: Option<Option<Point>>) -> R<(TextLook, Vec<u8>)> {
    let font = Yazi::new(false);
    let pad = if frame.is_some() { PAD * 2.0 } else { PAD };
    let lines = font.fold(&font.clean(raw)?, size, size.max(width - pad * 2.0));
    let w = lines.iter().map(|l| font.width(l, size)).fold(0.0, f64::max) + pad * 2.0 + 0.5;
    let h = lines.len() as f64 * size * LINE + pad * 2.0;
    let line = frame.flatten().map(|tip| {
        let far = |p: &Point| (p[0] - tip[0]).hypot(p[1] - tip[1]);
        let near = [[0.0, h / 2.0], [w, h / 2.0], [w / 2.0, 0.0], [w / 2.0, h]].into_iter().reduce(|a, b| if far(&b) < far(&a) { b } else { a }).unwrap();
        [tip, near]
    });
    let area = line.map_or(Rect { x: 0.0, y: 0.0, w, h }, |[tip, _]| { let [a, b] = sekil::corners(sekil::around(&[tip], 8.0)); sekil::around(&[[0.0, 0.0], [w, h], a, b], 0.0) });
    let mut c = Cizim::new(area.w, area.h, Some(&font));
    if let Some([tip, near]) = line { let mut d = vec![Seg::M(near), Seg::L(tip)]; sekil::arrow_head(&mut d, near, tip, 1.2); c.parts(area, &[Part { d, color, pen: Some(1.2), fill: None }]) }
    let (left, top) = (-area.x, area.h + area.y);
    if frame.is_some() { c.rect(left + 0.5, top - h + 0.5, w - 1.0, h - 1.0, Some(PAPER), Some((color, 1.0))) }
    for (i, l) in lines.iter().enumerate() { c.text(l, left + pad, top - pad - size * (0.92 + i as f64 * LINE), size, color) }
    Ok((TextLook { w, h, area, line }, c.turned(rotate)?))
}
pub fn stamp(raw: &str, color: Color, rotate: i32) -> R<(f64, f64, Vec<u8>)> {
    let font = Yazi::new(true);
    let t = font.clean(raw)?;
    let mut it = t.split('\n');
    let (title, sub) = (it.next().unwrap_or(""), it.next().unwrap_or(""));
    let w = font.width(title, 22.0).max(font.width(sub, 9.0)) + 28.0;
    let h = if sub.is_empty() { 38.0 } else { 50.0 };
    let mut c = Cizim::new(w, h, Some(&font));
    c.veil = Some(0.75);
    c.rect(1.5, 1.5, w - 3.0, h - 3.0, Some([255; 3]), Some((color, 2.5)));
    c.text(title, (w - font.width(title, 22.0)) / 2.0, if sub.is_empty() { 11.5 } else { 21.0 }, 22.0, color);
    c.text(sub, (w - font.width(sub, 9.0)) / 2.0, 8.5, 9.0, color);
    Ok((w, h, c.turned(rotate)?))
}

#[derive(Clone, Default)]
pub struct FieldStyle { pub color: Color, pub size: f64, pub align: i32, pub background: Option<Color>, pub border: Option<Color>, pub border_width: f64, pub multiline: bool, pub password: bool, pub comb: usize, /// Doluysa liste kutusudur; seçili satır boyanır.
    pub options: Option<Vec<String>> }
/// `bw`, `bh` ve `rotate`: alanın kutusu ve kendi dönüşü.
pub fn field_look(raw: &str, bw: f64, bh: f64, rotate: i32, s: &FieldStyle) -> R<Vec<u8>> {
    let font = Yazi::new(false);
    let (w, h) = if rotate % 180 != 0 { (bh, bw) } else { (bw, bh) };
    let text = font.clean(raw)?;
    let mut c = Cizim::new(w, h, Some(&font));
    let edge = if s.border.is_some() { s.border_width } else { 0.0 };
    if s.background.is_some() || s.border.is_some() { c.rect(edge / 2.0, edge / 2.0, w - edge, h - edge, s.background, s.border.map(|b| (b, edge))) }
    let pad = (edge * 2.0).max(2.0);
    let (rw, rh) = ((w - pad * 2.0).max(1.0), (h - pad * 2.0).max(1.0));
    let first = |v: f64, or: f64| if v != 0.0 { v } else { or };
    let row = |c: &mut Cizim, line: &str, size: f64, y: f64| { let free = rw - font.width(line, size); c.text(line, pad + match s.align { 1 => free / 2.0, 2 => free, _ => 0.0 }, y, size, s.color) };
    if let Some(list) = &s.options {
        let size = first(s.size, 12.0).min(rh / LINE);
        for (i, o) in list.iter().enumerate() {
            let top = h - pad - i as f64 * size * LINE;
            if top <= pad { continue }
            let bottom = pad.max(top - size * LINE);
            if *o == text { c.rect(pad, bottom, rw, top - bottom, Some([153, 194, 217]), None) }
            row(&mut c, &font.clean(o)?, size, top - size * 0.95);
        }
    } else if s.multiline {
        let mut size = first(s.size, 12.0).min(rh / LINE);
        let mut lines = font.fold(&text, size, rw);
        while s.size == 0.0 && size > 4.0 && lines.len() as f64 * size * LINE > rh { size -= 0.5; lines = font.fold(&text, size, rw) }
        for (i, l) in lines.iter().enumerate() { row(&mut c, l, size, h - pad - size * (0.92 + i as f64 * LINE)) }
    } else {
        let line = if s.password { "*".repeat(text.chars().count()) } else { text.replace('\n', " ") };
        let natural = (rh * 0.8).min(24.0);
        // Kutudan taşan yazı okunmaz; belgenin istediği boy kutuya sığmıyorsa küçültülür.
        let size = if s.size != 0.0 { s.size.min(h * 0.8) } else { (if s.comb > 0 { natural } else { natural.min(rw / font.width(&line, 1.0).max(0.01)) }).max(4.0) };
        let y = (h - size * 0.72) / 2.0;
        if s.comb > 0 { for (i, q) in line.chars().enumerate() { let q = q.to_string(); c.text(&q, w / s.comb as f64 * (i as f64 + 0.5) - font.width(&q, size) / 2.0, y, size, s.color) } } else { row(&mut c, &line, size, y) }
    }
    c.wrap(bw, bh, rotate)
}
