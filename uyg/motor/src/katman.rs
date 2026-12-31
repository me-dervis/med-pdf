//! Sayfaların üstüne serilecek katmanı küçük bir PDF olarak hazırlar. Koordinatlar sol üst kökenli ve noktadır.
use crate::agac::{Agac, Kutu, dict, n as name, nums, obj, packed, stream};
use crate::belge::{PageSize, R, Rect, fail};
use crate::tara::{Token, tokens};
use crate::tel::{Bytes, Lay};
use crate::yaz::{Color, Nesneler, Yazi, n, rgb};
use lopdf::{Document, Object, ObjectId};
use memchr::memmem::find;
use regex::bytes::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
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
fn shift(o: &mut Object, by: u32) {
    match o { Object::Reference(id) => id.0 += by, Object::Array(a) => a.iter_mut().for_each(|x| shift(x, by)), Object::Dictionary(d) => d.iter_mut().for_each(|(_, x)| shift(x, by)), Object::Stream(s) => s.dict.iter_mut().for_each(|(_, x)| shift(x, by)), _ => {} }
}
/// İçeriğin ardında bıraktığı durum: başına `q` gerekiyor mu, sonuna kaç `Q` gerekiyor. Durumu değiştirip fazladan `Q` yazan içerik sarılamaz; yanıt boştur.
fn wrap(b: &[u8]) -> Option<(bool, usize)> {
    let (mut dirty, mut extra, mut deep) = (false, false, 0usize);
    tokens(b, |t| if let Token::Op(o) = t { match &o[..] { "q" => deep += 1, "Q" => if deep > 0 { deep -= 1 } else { extra = true }, "BMC" | "BDC" | "EMC" | "MP" | "DP" | "Do" => {} _ => dirty |= deep == 0 } });
    (!(dirty && extra)).then_some((dirty, deep + dirty as usize))
}
/// Katman belgesinin sayfalarını `a` içine Form XObject olarak taşır; yazı tipi ve resimler sayfalar arasında paylaşılır.
fn forms(a: &mut Agac, layer: &[u8], touched: &mut BTreeSet<ObjectId>) -> Option<Vec<ObjectId>> {
    let mut l = Agac { d: Document::load_mem(layer).ok()? };
    let (mut out, by) = (vec![], a.d.max_id);
    for p in l.pages() {
        let [Object::Reference(c)] = l.contents(p)[..] else { return None };
        if l.turn(p) != 0 || out.contains(&c) { return None }
        let (b, res) = (l.crop(p), dict(l.inherited(p, "Resources")).cloned().unwrap_or_default());
        let Object::Stream(s) = l.d.objects.get_mut(&c)? else { return None };
        s.dict.extend(&obj([("Type", name("XObject")), ("Subtype", name("Form")), ("BBox", nums(&[b.x, b.y, b.x + b.w, b.y + b.h])), ("Matrix", nums(&[1.0, 0.0, 0.0, 1.0, -b.x, -b.y])), ("Resources", res.into())]));
        out.push(c);
    }
    for (id, mut o) in l.d.objects {
        if dict(&o).is_some_and(|d| d.get(b"Type").and_then(Object::as_name).is_ok_and(|t| [&b"Page"[..], b"Pages", b"Catalog"].contains(&t))) { continue }
        shift(&mut o, by);
        let id = (id.0 + by, id.1);
        a.d.max_id = a.d.max_id.max(id.0);
        a.d.objects.insert(id, o);
        touched.insert(id);
    }
    Some(out.into_iter().map(|c| (c.0 + by, c.1)).collect())
}
/// Resimlerin baytları gerekmez; değişmeyen nesneler yeniden yazılmaz.
fn bare(id: ObjectId, o: &mut Object) -> Option<(ObjectId, Object)> {
    if let Object::Stream(s) = o && s.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|t| t == b"Image") { s.content = vec![] }
    Some((id, o.clone()))
}
/// Sonuna yazılacak belge. Şifreli olanın içeriği çözülmüş gelir; anahtarı değiştirecek bir eksiği varsa yanıt boştur.
fn grab(pdf: &[u8], password: &str, tag: &str) -> Option<Agac> {
    let how = lopdf::LoadOptions { password: (!password.is_empty()).then(|| password.into()), filter: Some(bare), ..Default::default() };
    let mut d = Document::load_mem_with_options(pdf, how).ok().filter(|d| d.catalog().is_ok() && !d.trailer.has(b"Encrypt"))?;
    if let Some(s) = &d.encryption_state { d.trailer.get(b"ID").ok()?; let id = s.encrypt_object_id()?; d.trailer.set("Encrypt", Object::Reference(id)) }
    tag.bytes().all(|c| c.is_ascii_alphanumeric()).then_some(Agac { d })
}
/// Yeni ve değişen nesneleri belgenin sonuna yazar; şifreli belgede aynı anahtarla şifrelenirler.
fn seal(pdf: &[u8], mut a: Agac, touched: &BTreeSet<ObjectId>) -> Option<Vec<u8>> {
    if let Some(s) = a.d.encryption_state.take() { for id in touched { lopdf::encryption::encrypt_object(&s, *id, a.d.objects.get_mut(id)?).ok()? } }
    let new = Nesneler::after(a.d.max_id as usize);
    crate::imzala::add(pdf, &a, new, touched).ok()
}
fn bodies(a: &Agac, c: &[Object]) -> Option<Vec<Vec<u8>>> { c.iter().map(|o| stream(a.at(o))?.get_plain_content_with_limit(1 << 30).ok()).collect() }
/// Katmanları belgenin sonuna doğrudan yazar; özgün baytlar değişmez. `sizes`: PDFium'un bildirdiği sayfa boyları. PDFium'a bırakılması gereken sayfalar da döner; belge uygun değilse yanıt boştur.
pub fn lay(pdf: &[u8], password: &str, layer: &[u8], tag: &str, under: bool, pages: &[Lay], sizes: &[PageSize]) -> Option<(Vec<u8>, Vec<Lay>)> {
    let mut a = grab(pdf, password, tag)?;
    let ids = a.pages();
    if ids.len() != sizes.len() || pages.iter().any(|l| l.page >= ids.len()) { return None }
    let (mut touched, mut rest) = (BTreeSet::new(), vec![]);
    let forms = forms(&mut a, layer, &mut touched)?;
    let mut ready: HashMap<String, Object> = HashMap::new();
    let mut put = |a: &mut Agac, touched: &mut BTreeSet<ObjectId>, ops: String| ready.entry(ops).or_insert_with_key(|ops| { let o = a.add(packed(obj([]), ops.as_bytes())); touched.extend(o.as_reference()); o }).clone();
    for l in pages {
        let (p, form) = (ids[l.page], *forms.get(l.source)?);
        let mut c = a.contents(p);
        let Some((at, dirty, close)) = (|| {
            let body = bodies(&a, &c)?;
            // Alta konan katman, en alttaki arka planların üstüne gelir. Arka plan başka içerikle aynı akıştaysa yerini PDFium bulur.
            let ground = |b: &&Vec<u8>| ["/MEDPDF_background BMC", "/MEDPDF_renk BMC"].iter().any(|t| b.starts_with(t.as_bytes())) && find(b, b"EMC").is_some_and(|i| b[i + 3..].trim_ascii().is_empty());
            let at = if tag == "background" { 0 } else { body.iter().take_while(ground).count() };
            if !under { let (dirty, close) = wrap(&body[at..].join(&b'\n'))?; return Some((at, dirty, close)) }
            (tag == "background" || !body[at..].iter().any(|b| find(b, b"/MEDPDF_background").or(find(b, b"/MEDPDF_renk")).is_some())).then_some((at, false, 0))
        })() else { rest.push(l.clone()); continue };
        // PDFium'un gördüğü sayfa: kırpma kutusunun sayfa sınırı içinde kalan bölümü.
        let (m, k, turn) = (a.sheet(p), a.crop(p), a.turn(p));
        let (x, y) = (k.x.max(m.x), k.y.max(m.y));
        let b = Kutu { x, y, w: (k.x + k.w).min(m.x + m.w) - x, h: (k.y + k.h).min(m.y + m.h) - y };
        let (w, h) = if turn % 180 != 0 { (b.h, b.w) } else { (b.w, b.h) };
        if turn % 90 != 0 || (w - sizes[l.page].width).abs() > 0.01 || (h - sizes[l.page].height).abs() > 0.01 { rest.push(l.clone()); continue }
        let to = match turn { 90 => [0.0, 1.0, -1.0, 0.0, b.x + b.w, b.y], 180 => [-1.0, 0.0, 0.0, -1.0, b.x + b.w, b.y + b.h], 270 => [0.0, -1.0, 1.0, 0.0, b.x, b.y + b.h], _ => [1.0, 0.0, 0.0, 1.0, b.x, b.y] };
        // Kaynaklar başka sayfayla paylaşılıyor olabilir; sayfaya kendi kopyası yazılır.
        let mut res = dict(a.inherited(p, "Resources")).cloned().unwrap_or_default();
        let mut own = a.dict(&res, "XObject").cloned().unwrap_or_default();
        let key = (0..).map(|i| format!("MED{i}")).find(|k| !own.has(k.as_bytes()))?;
        own.set(key.clone(), Object::Reference(form));
        res.set("XObject", own);
        // Her parça ayrı akıştadır: katman sonradan kaldırılınca PDFium yalnızca onun akışını yeniden yazar.
        let look = put(&mut a, &mut touched, format!("/MEDPDF_{tag} BMC\nq {} cm /{key} Do Q\nEMC\n", to.map(n).join(" ")));
        if dirty { c.insert(at, put(&mut a, &mut touched, "q\n".into())) }
        if close > 0 { c.push(put(&mut a, &mut touched, "Q\n".repeat(close))) }
        c.insert(if under { at } else { c.len() }, look);
        let page = a.page_mut(p);
        page.set("Resources", res);
        page.set("Contents", c);
        touched.insert(p);
    }
    Some((seal(pdf, a, &touched)?, rest))
}
/// Katmanları sayfalardan çıkarır; yeni sürüm (hiç katman bulunmadıysa boş) ve PDFium'a bırakılan sayfalar döner. Belge uygun değilse yanıt boştur.
pub fn lift(pdf: &[u8], password: &str, tag: &str, pages: &[usize], count: usize) -> Option<(Option<Vec<u8>>, Vec<usize>)> {
    let mut a = grab(pdf, password, tag)?;
    let ids = a.pages();
    if ids.len() != count || pages.iter().any(|p| *p >= count) { return None }
    // Hem buradan hem PDFium'dan çıkan yazılış: im, kendi içinde kapanan çizim, im sonu.
    let look = Regex::new(&format!(r"/MEDPDF_{tag} BMC\s+(?:q\s+(?:(?:[-+.\d]+\s+)+(?:cm|w|J|j|M|g|G|rg|RG)\s+|/\w+\s+gs\s+)*/[^\s/<>\[\](){{}}%]+\s+Do\s+Q\s+)+EMC(?:\s+|$)")).ok()?;
    let used = Regex::new(r"/([^\s/<>\[\](){}%]+)\s+Do\s").ok()?;
    let mark = format!("MEDPDF_{tag}");
    let (mut touched, mut rest) = (BTreeSet::new(), vec![]);
    for &i in pages {
        let p = ids[i];
        let c = a.contents(p);
        let Some(mut body) = bodies(&a, &c) else { rest.push(i); continue };
        if !body.iter().any(|b| find(b, mark.as_bytes()).is_some()) { continue }
        let (mut names, mut left) = (BTreeSet::new(), vec![]);
        for (o, b) in c.into_iter().zip(&mut body) {
            if !look.is_match(b) { left.push((o, None)); continue }
            for m in look.find_iter(b) { names.extend(used.captures_iter(m.as_bytes()).map(|x| x[1].to_vec())) }
            *b = look.replace_all(b, &b""[..]).into_owned();
            // Geriye yalnızca kendi içinde kapanan durum komutları kaldıysa akış da gider.
            let (mut idle, mut deep) = (true, 0);
            tokens(b, |t| if let Token::Op(o) = t { match &o[..] { "q" => deep += 1, "Q" => { deep -= 1; idle &= deep >= 0 } "cm" | "w" | "J" | "j" | "gs" => idle &= deep > 0, _ => idle = false } });
            if idle && deep == 0 { b.clear() } else { left.push((o, Some(b.clone()))) }
        }
        if body.iter().any(|b| find(b, mark.as_bytes()).is_some()) { rest.push(i); continue }
        let c: Vec<Object> = left.into_iter().map(|(o, new)| match new { Some(b) => { let o = a.add(packed(obj([]), b)); touched.extend(o.as_reference()); o } None => o }).collect();
        let mut res = dict(a.inherited(p, "Resources")).cloned().unwrap_or_default();
        if let Some(mut own) = a.dict(&res, "XObject").cloned() {
            names.retain(|k| !body.iter().any(|b| used.captures_iter(b).any(|x| x[1] == k[..])));
            for k in &names { own.remove(k); }
            res.set("XObject", own);
        }
        let page = a.page_mut(p);
        if !names.is_empty() { page.set("Resources", res) }
        page.set("Contents", c);
        touched.insert(p);
    }
    Some((if touched.is_empty() { None } else { Some(seal(pdf, a, &touched)?) }, rest))
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::oku::Dosya;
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
    /// Çok sayfaya konan üstbilgi, PDFium sayfa sayfa yazmadan tek seferde eklenir.
    #[test]
    fn layers_land_on_many_pages_in_one_go() {
        let mut o = Nesneler::default();
        let shared = o.add("<</ProcSet[/PDF]>>");
        let bodies = ["1 0 0 1 5 9 cm (Q) Tj", "q 1 0 0 rg 0 0 9 9 re f Q", "q q 2 0 0 2 0 0 cm", "1 g Q 0 g"].map(|b| o.packed("", b.as_bytes()));
        let tree = o.len() + 41;
        let kids: String = (0..40).map(|i| format!("{} 0 R ", o.add(format!("<</Type/Page/Parent {tree} 0 R/Contents {} 0 R{}>>", bodies[i % 4], if i == 5 { "/Rotate 90/CropBox[10 20 110 900]" } else { "" })))).collect();
        o.add(format!("<</Type/Pages/Count 40/Resources {shared} 0 R/MediaBox[0 0 200 300]/Kids[{kids}]>>"));
        let root = o.add(format!("<</Type/Catalog/Pages {tree} 0 R>>"));
        let pdf = o.file(root);
        let sizes: Vec<PageSize> = (0..40).map(|i| if i == 5 { PageSize { width: 280.0, height: 100.0 } } else { PageSize { width: 200.0, height: 300.0 } }).collect();
        let text = |t: String| Item::Text { text: t, x: 20.0, y: 20.0, size: 9.0, color: None, opacity: None, angle: None, align: None, bold: false, hidden: false, width: None };
        let sheets: Vec<Sheet> = sizes.iter().enumerate().map(|(i, s)| Sheet { w: s.width, h: s.height, items: vec![text(format!("Sayfa {i}"))] }).collect();
        let pages: Vec<Lay> = (0..40).map(|i| Lay { page: i, source: i }).collect();
        let put = |pdf: &[u8], tag: &str, under: bool| lay(pdf, "", &overlay(&sheets).ok().unwrap(), tag, under, &pages, &sizes).unwrap();
        let read = |b: &[u8]| { let a = Dosya::scan(b).unwrap().tree().unwrap(); let c: Vec<Vec<String>> = a.pages().iter().map(|p| a.contents(*p).iter().map(|o| String::from_utf8(crate::agac::decoded(stream(a.at(o)).unwrap())).unwrap()).collect()).collect(); (a, c) };

        let (out, rest) = put(&pdf, "headfoot", false);
        // Belge `%%EOF` ile, satır sonu olmadan biter; eklenenler yeni satırda başlar.
        assert!(out.starts_with(&pdf) && pdf.ends_with(b"%%EOF") && out[pdf.len()] == b'\n');
        // Yalnızca durumu bozup fazladan Q yazan sayfalar PDFium'a kalır.
        assert_eq!(rest.iter().map(|l| l.page).collect::<Vec<_>>(), (0..40).filter(|i| i % 4 == 3).collect::<Vec<_>>());
        let (a, c) = read(&out);
        let look = "/MEDPDF_headfoot BMC\nq 1 0 0 1 0 0 cm /MED0 Do Q\nEMC\n";
        assert_eq!(c[0], ["q\n", "1 0 0 1 5 9 cm (Q) Tj", "Q\n", look]);
        assert_eq!(c[1], ["q 1 0 0 rg 0 0 9 9 re f Q", look]);
        assert_eq!(c[2], ["q q 2 0 0 2 0 0 cm", "Q\nQ\n", look]);
        assert_eq!(c[3].len(), 1);
        assert!(c[5][1].contains("q 0 1 -1 0 110 20 cm"), "{}", c[5][1]);
        // Yazı tipi bir kez gömülür, ortak kaynaklar değişmez, her sayfa yalnızca kendi katmanını taşır.
        assert_eq!(a.d.objects.values().filter(|o| dict(o).is_some_and(|d| d.has(b"FontFile2"))).count(), 1);
        assert!(!a.d.get_dictionary((shared as u32, 0)).unwrap().has(b"XObject"));
        let used: BTreeSet<ObjectId> = a.pages().iter().filter_map(|p| { let x = a.dict(dict(a.inherited(*p, "Resources"))?, "XObject")?; assert_eq!(x.len(), 1); x.get(b"MED0").ok()?.as_reference().ok() }).collect();
        assert_eq!(used.len(), 30);

        // Alta konan katman arka planın üstünde, sayfanın altında kalır.
        let (ground, _) = put(&out, "background", true);
        let (both, rest) = put(&ground, "watermark", true);
        assert!(rest.is_empty());
        let c = &read(&both).1[1];
        assert!(c[0].starts_with("/MEDPDF_background BMC") && c[1].starts_with("/MEDPDF_watermark BMC") && c[2].starts_with("q 1 0 0 rg") && c[3] == look, "{c:?}");
    
        // Kaldırılan katman ardında yazısını bırakmaz, ötekilere dokunmaz.
        let all: Vec<usize> = (0..40).collect();
        let (gone, rest) = lift(&both, "", "headfoot", &all, 40).unwrap();
        let gone = gone.unwrap();
        assert!(rest.is_empty() && gone.starts_with(&both));
        let (a, c) = read(&gone);
        assert_eq!(c[0][2..], ["q\n", "1 0 0 1 5 9 cm (Q) Tj", "Q\n"]);
        assert!(c[1].len() == 3 && c[1][1].starts_with("/MEDPDF_watermark BMC"));
        let own = a.dict(dict(a.inherited(a.pages()[1], "Resources")).unwrap(), "XObject").unwrap();
        assert!(own.len() == 2 && !own.has(b"MED0"));
        assert!(lift(&gone, "", "headfoot", &all, 40).unwrap() == (None, vec![]));
        // Eski sürümün PDFium'a yazdırdığı biçimler: ayrı akışta ve sayfa içeriğiyle aynı akışta.
        let old = |body: &str| { let mut o = Nesneler::default(); let c = o.packed("", body.as_bytes()); o.add(format!("<</Type/Page/Parent 3 0 R/MediaBox[0 0 9 9]/Contents {c} 0 R/Resources<</XObject<</FXX1 1 0 R/Im0 1 0 R>>>>>>")); o.add("<</Type/Pages/Count 1/Kids[2 0 R]>>"); let r = o.add("<</Type/Catalog/Pages 3 0 R>>"); lift(&o.file(r), "", "headfoot", &[0], 1).unwrap() };
        let own = "q\n1.5 0 0 1.5 -7 -8 cm\n1 w 0 J 0 j\n/FXE1 gs /MEDPDF_headfoot BMC\nq 1 0 0 .99999994 0 0 cm /FXX1 Do Q\nEMC\n";
        assert!(read(&old(&format!("{own}Q\n")).0.unwrap()).1[0].is_empty());
        let (a, c) = read(&old(&format!("{own}q /Im0 Do Q\nQ\n")).0.unwrap());
        assert_eq!(c[0], ["q\n1.5 0 0 1.5 -7 -8 cm\n1 w 0 J 0 j\n/FXE1 gs q /Im0 Do Q\nQ\n"]);
        assert!(!a.dict(dict(a.inherited(a.pages()[0], "Resources")).unwrap(), "XObject").unwrap().has(b"FXX1"));
        // Tanınmayan biçim PDFium'a kalır.
        assert_eq!(old("/MEDPDF_headfoot BMC 0 0 1 1 re f EMC"), (None, vec![0]));
    }
    /// Şifreli belgede eklenenler aynı anahtarla şifrelenir; parola ve koruma olduğu gibi kalır.
    #[test]
    fn layers_stay_encrypted() {
        let mut o = Nesneler::default();
        let c = o.packed("", b"q Q");
        o.add(format!("<</Type/Page/Parent 3 0 R/MediaBox[0 0 200 300]/Contents {c} 0 R/LastModified(D:2026)>>"));
        o.add("<</Type/Pages/Count 1/Kids[2 0 R]>>");
        let root = o.add("<</Type/Catalog/Pages 3 0 R>>");
        let mut d = Document::load_mem(&o.file(root)).unwrap();
        let bare = |d: &mut Document| { let mut b = vec![]; d.save_to(&mut b).unwrap(); b };
        d.trailer.set("ID", Object::Array(vec![crate::agac::ascii("bir"), crate::agac::ascii("iki")]));
        let state = lopdf::EncryptionState::try_from(lopdf::EncryptionVersion::V2 { document: &d, owner_password: "sahip", user_password: "okur", key_length: 128, permissions: lopdf::Permissions::PRINTABLE }).unwrap();
        d.encrypt(&state).unwrap();
        let pdf = bare(&mut d);
        let text = Item::Text { text: "Sayfa".into(), x: 20.0, y: 20.0, size: 9.0, color: None, opacity: None, angle: None, align: None, bold: false, hidden: false, width: None };
        let layer = overlay(&[Sheet { w: 200.0, h: 300.0, items: vec![text] }]).ok().unwrap();
        let sizes = [PageSize { width: 200.0, height: 300.0 }];
        for word in ["okur", "sahip"] {
            let put = lay(&pdf, word, &layer, "headfoot", false, &[Lay { page: 0, source: 0 }], &sizes).unwrap().0;
            assert!(put.starts_with(&pdf) && find(&put, b"CIDInit").is_none(), "yazı tipi açıkta");
            assert!(Document::load_mem(&put).is_ok_and(|d| d.trailer.has(b"Encrypt")));
            for other in ["okur", "sahip"] {
                let a = grab(&put, other, "headfoot").unwrap();
                let p = a.pages()[0];
                assert_eq!(bodies(&a, &a.contents(p)).unwrap()[1], b"/MEDPDF_headfoot BMC\nq 1 0 0 1 0 0 cm /MED0 Do Q\nEMC\n");
                assert_eq!(a.page(p).get(b"LastModified").unwrap().as_str().unwrap(), b"D:2026");
            }
            let gone = lift(&put, word, "headfoot", &[0], 1).unwrap().0.unwrap();
            assert_eq!(bodies(&grab(&gone, word, "x").unwrap(), &grab(&gone, word, "x").unwrap().contents((2, 0))).unwrap(), [b"q Q"]);
        }
        assert!(lay(&pdf, "yanlış", &layer, "headfoot", false, &[Lay { page: 0, source: 0 }], &sizes).is_none());
    }
}
