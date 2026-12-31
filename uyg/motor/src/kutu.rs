//! Düzenleme kipi: sayfadaki yazıları satır ve paragraf kutularına ayırır, kutuda yapılan değişikliği sayfaya işler.
//! Bütün ölçüler ekranda görünen sayfaya göredir (sol üst köken, nokta). Değişmeyen satırların nesnelerine dokunulmaz.
use crate::aile::{Face, face, families, nearest};
use crate::altkume::subset;
use crate::ara::blank;
use crate::belge::{Belge, Bitmap, R, Rect, View, fail, round};
use crate::cizgi::{Bar, Path, Rules, read_rules};
use crate::icerik::{Area, FORM, IMAGE, PATH, TEXT, colour};
use crate::it::{Thing, push_down};
use crate::not::Space;
use crate::onar::{DRAWN, Dotted, Drawn, drawn_code, math_codes, object_texts};
use crate::pdfium::H;
use crate::resim::{Yer, erase};
use crate::tel::{Align, Axis, Bytes, BlockChange, BlockKind, EditBlock, EditLine, EditPage, EditRun, Glyphs, LiftRule, LiftWord, OutLine, RunStyle, Side};
use crate::yaz::Color;
use regex::Regex;
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::ffi::c_ulong;
use std::rc::Rc;
use std::sync::LazyLock;
use unicode_general_category::{GeneralCategory as Gc, get_general_category};

/// Düzenleme sayfanın başka bir yerini bozacaksa verilen ileti; pencere bunu görünce kullanıcıya sorar.
pub const SIDE_EFFECT: &str = "Bu sayfadaki bazı gölge ya da saydam bölümler düzenlemeden sonra aynı görünmeyecek.";
/// Uzayan yazı alttakileri sayfanın dışına itecekse verilen ileti.
pub const NO_ROOM: &str = "Yazı uzayınca bu sayfaya sığmıyor; alttaki bölümler sıkışacak ya da sayfanın dışında kalacak.";

type M6 = [f64; 6];
/// Önce `n`, sonra `m` uygulanır.
fn mul(m: M6, n: M6) -> M6 { [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]] }
fn inv(m: M6) -> M6 { let k = m[0] * m[3] - m[1] * m[2]; let k = if k != 0.0 { k } else { 1e-9 }; [m[3] / k, -m[1] / k, -m[2] / k, m[0] / k, (m[2] * m[5] - m[3] * m[4]) / k, (m[1] * m[4] - m[0] * m[5]) / k] }
fn put(m: M6, x: f64, y: f64) -> [f64; 2] { [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] }
const ONE: M6 = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
fn round2(v: f64) -> f64 { round(v * 100.0) / 100.0 }
fn trim(s: &str) -> &str { s.trim_matches(blank) }
fn trim_end(s: &str) -> &str { s.trim_end_matches(blank) }
fn len16(s: &str) -> usize { s.encode_utf16().count() }
fn low(v: impl Iterator<Item = f64>) -> f64 { v.fold(f64::INFINITY, f64::min) }
fn high(v: impl Iterator<Item = f64>) -> f64 { v.fold(f64::NEG_INFINITY, f64::max) }
fn sorted(mut v: Vec<f64>) -> Vec<f64> { v.sort_by(f64::total_cmp); v }
fn is_lower(c: char) -> bool { get_general_category(c) == Gc::LowercaseLetter }

/// `out`: nesnenin içinde durduğu yerden ekrana.
#[derive(Clone, Copy)]
pub struct Leaf { pub obj: H, pub form: H, out: M6, /// Grubun içinden sayfanın kendi koordinatına.
    chain: M6, top: usize }
#[derive(Clone)]
struct Piece {
    leaf: Leaf, text: String, x: f64, end: f64, base: f64, size: f64, style: RunStyle, key: String, font: H, name: String, alpha: u32, angle: f64, m: M6, blank: bool, rect: Rect,
    /// Adı yazılmamış "i" içeriyor.
    fixed: bool, pt: f64,
    /// Harflerin olağan yerleşiminden artan boşluk.
    loose: f64,
    /// Birkaç hücreye yayılan nesnenin bu hücreye düşen parçası.
    part: Option<Part>,
    echo: Vec<Echo>
}
/// Kalın ya da gölgeli görünsün diye aynı yazının biraz kaydırılıp yeniden çizilmiş kopyası. PDFium metinde bir kez verir; yazıyla birlikte düzenlenir.
#[derive(Clone, Copy)]
struct Echo { leaf: Leaf, dx: f64, dy: f64, color: [u32; 4] }
impl Piece { fn leaves(&self) -> impl Iterator<Item = Leaf> + '_ { std::iter::once(self.leaf).chain(self.echo.iter().map(|e| e.leaf)) } }
/// `whole`: nesnenin bütünü, `of`: kaç parçaya ayrıldığı.
#[derive(Clone)]
struct Part { whole: usize, of: usize, glyphs: Vec<Glyph> }
#[derive(Clone, Copy)]
struct Glyph { c: char, x: f64, y: f64, end: f64 }
#[derive(Clone)]
struct Line { pieces: Vec<usize>, x: f64, end: f64, base: f64, size: f64 }
#[derive(Clone, Copy)]
enum Own { Piece(usize), All(usize) }
struct Block { view: EditBlock, lines: Vec<Line>, leaf: Option<Own>, /// Paragraf satırları iki yana yaslı.
    tight: bool }
struct Seen { leaf: Leaf, kind: i32, rect: Option<Rect> }
struct Sheet { blocks: Vec<Block>, pieces: Vec<Piece>, to_user: M6, w: f64, h: f64, scanned: bool, all: Vec<Seen>, /// Belgede yalnızca birleşik harfin (ﬁ) içinde geçen harfler; yazı tipi bunları tek başına yazamaz.
    joined: HashSet<(H, char)> }
/// Çizgisiyle de boyanan yazı (sahte kalın, içi boş harf): boyama biçimi, çizgi rengi ve kalınlığı.
#[derive(Clone, Copy)]
struct Outline { mode: i32, color: Option<[u32; 4]>, width: f32 }
impl Outline {
    fn of(d: &Belge, o: H) -> Outline { let mut width = 0f32; unsafe { (d.m.FPDFPageObj_GetStrokeWidth)(o, &mut width) }; Outline { mode: unsafe { (d.m.FPDFTextObj_GetTextRenderMode)(o) }, color: colour(d.m.FPDFPageObj_GetStrokeColor, o), width } }
    /// Çizgi, yazının dolgusuyla aynı renkteyse yeni renge o da geçer.
    fn recolor(mut self, old: [u32; 3], new: [u32; 3]) -> Outline { if let Some(c) = &mut self.color && c[..3] == old { c[..3].copy_from_slice(&new) } self }
    fn lay(&self, d: &Belge, o: H) {
        if self.mode <= 0 { return }
        let m = d.m;
        unsafe {
            if let Some([r, g, b, a]) = self.color { (m.FPDFPageObj_SetStrokeColor)(o, r, g, b, a); }
            (m.FPDFPageObj_SetStrokeWidth)(o, self.width);
            (m.FPDFTextObj_SetTextRenderMode)(o, self.mode);
        }
    }
}
impl Sheet {
    /// `from` sırasından sonraki nesneler `by` kadar yer değiştirdi.
    fn shift(&mut self, from: usize, by: i64) {
        for l in self.pieces.iter_mut().flat_map(|p| std::iter::once(&mut p.leaf).chain(p.echo.iter_mut().map(|e| &mut e.leaf))).chain(self.all.iter_mut().map(|x| &mut x.leaf)) { if l.top >= from { l.top = (l.top as i64 + by).max(0) as usize } }
    }
    fn leaves(&self, b: &Block) -> Vec<Leaf> { match b.leaf { Some(Own::Piece(i)) => self.pieces[i].leaves().collect(), Some(Own::All(i)) => vec![self.all[i].leaf], None => b.lines.iter().flat_map(|l| &l.pieces).flat_map(|&i| self.pieces[i].leaves()).collect() } }
}
fn plain_name(d: &Belge, font: H) -> String { let n = d.font_name(font); if n.len() > 7 && n.as_bytes()[..6].iter().all(u8::is_ascii_uppercase) && n.as_bytes()[6] == b'+' { n[7..].into() } else { n } }

#[allow(clippy::too_many_arguments)]
fn walk(d: &Belge, page: H, form: H, out: M6, chain: M6, top: usize, deep: usize, list: &mut Vec<Leaf>) {
    let m = d.m;
    let n = unsafe { if form.is_null() { (m.FPDFPage_CountObjects)(page) } else { (m.FPDFFormObj_CountObjects)(form) } };
    for i in 0..n {
        let obj = unsafe { if form.is_null() { (m.FPDFPage_GetObject)(page, i) } else { (m.FPDFFormObj_GetObject)(form, i as c_ulong) } };
        if obj.is_null() { continue }
        let at = if form.is_null() { i as usize } else { top };
        if d.kind(obj) == FORM { if deep < 6 { let k = d.matrix(obj).unwrap_or(ONE); walk(d, page, obj, mul(out, k), mul(chain, k), at, deep + 1, list) } } else { list.push(Leaf { obj, form, out, chain, top: at }) }
    }
}
/// `top` sırasındaki grubun (Form XObject) içindeki nesneler; ölçüler sayfanın kendi koordinatındadır.
pub fn inside(d: &Belge, form: H, top: usize) -> Vec<Leaf> { let (mut list, k) = (vec![], d.matrix(form).unwrap_or(ONE)); walk(d, std::ptr::null_mut(), form, k, k, top, 1, &mut list); list }
pub fn alone(obj: H) -> Leaf { Leaf { obj, form: std::ptr::null_mut(), out: ONE, chain: ONE, top: 0 } }
pub fn seen_rect(d: &Belge, l: &Leaf) -> Option<Rect> {
    let b = d.bounds(l.obj)?;
    Some(crate::sekil::around(&[[b.l, b.b], [b.r, b.b], [b.l, b.t], [b.r, b.t]].map(|[x, y]| put(l.out, x, y)), 0.0))
}
struct Known { name: String, near: String, bold: bool, italic: bool, widths: RefCell<HashMap<char, f64>> }
/// Yazı tipi bilgisi sayfa başına bir kez okunur.
struct Book<'a> { d: &'a Belge, known: RefCell<HashMap<H, Rc<Known>>> }
impl Book<'_> {
    fn new(d: &Belge) -> Book<'_> { Book { d, known: RefCell::default() } }
    fn get(&self, font: H) -> Rc<Known> {
        self.known.borrow_mut().entry(font).or_insert_with(|| {
            let name = plain_name(self.d, font);
            let (flags, weight) = unsafe { ((self.d.m.FPDFFont_GetFlags)(font), (self.d.m.FPDFFont_GetWeight)(font)) };
            let n = name.to_lowercase();
            let is = |l: &[&str]| l.iter().any(|w| n.contains(w));
            Rc::new(Known { near: nearest(&name, flags.max(0)), bold: is(&["bold", "black", "heavy", "demi"]) || weight >= 600, italic: is(&["italic", "oblique"]) || flags > 0 && flags & 0x40 != 0, widths: RefCell::default(), name })
        }).clone()
    }
    fn width(&self, font: H, c: char) -> f64 { let f = self.get(font); if let Some(w) = f.widths.borrow().get(&c) { return *w } let w = self.d.advance(font, c as u32, 1000.0) / 1000.0; f.widths.borrow_mut().insert(c, w); w }
    /// Adı yazılmamış harfler belgedeki kendi ölçüsüyle sayılır.
    fn real(&self, font: H, c: char, dot: Option<Dotted>, own: Option<&Drawn>) -> f64 {
        if let Some(d) = dot && c == 'i' { return d.width }
        own.and_then(|o| o.widths.get(&drawn_code(c)?)).copied().unwrap_or_else(|| self.width(font, c))
    }
}
fn mark(code: u32) -> char { char::from_u32(DRAWN + code).unwrap_or(' ') }

/// Adından ailesi anlaşılmayan tipin (“CIDFont+F1”) ailesi ve kalınlığı, harf genişlikleri tutan bilgisayar tipinden bulunur; yazılan yeni harfler yanındakilerden ayrılmasın.
fn measured(book: &Book, list: &mut [Piece]) {
    let mut seen: HashMap<H, HashSet<char>> = HashMap::new();
    // Tanınmayan ad, ancak “tırnaklı” işareti verilince tırnaklı aileye gider.
    for p in list.iter().filter(|p| p.style.drawn.is_none() && nearest(&p.name, 0) != nearest(&p.name, 2)) { seen.entry(p.font).or_default().extend(p.text.chars().filter(|c| c.is_alphabetic())) }
    for (font, letters) in seen {
        let own: Vec<(char, f64)> = letters.into_iter().map(|c| (c, book.width(font, c))).filter(|x| x.1 > 0.0).collect();
        if own.len() < 6 { continue }
        let far = |name: &str, bold: bool| -> Option<f64> {
            let f = face(name, bold, false);
            let f = ttf_parser::Face::parse(&f.bytes, 0).ok()?;
            let em = f.units_per_em() as f64;
            Some(own.iter().map(|&(c, w)| f.glyph_index(c).and_then(|g| f.glyph_hor_advance(g)).map_or(1.0, |a| (a as f64 / em - w).abs())).sum::<f64>() / own.len() as f64)
        };
        let best = families().iter().flat_map(|n| [(n, false), (n, true)]).filter_map(|(n, b)| Some((far(n, b)?, n, b))).min_by(|a, b| a.0.total_cmp(&b.0));
        let Some((_, name, bold)) = best.filter(|x| x.0 < 0.004) else { continue };
        for p in list.iter_mut().filter(|p| p.font == font) { (p.style.near, p.style.bold) = (name.clone(), bold); p.key += &format!(" {bold}") }
    }
}
fn read_pieces(d: &Belge, tp: H, all: &[Leaf]) -> Vec<Piece> {
    let m = d.m;
    let book = Book::new(d);
    let read = object_texts(d, tp);
    let math = math_codes(d, tp);
    let mut out: Vec<Piece> = vec![];
    let mut silent: Vec<&Leaf> = vec![];
    for l in all {
        if d.kind(l.obj) != TEXT || matches!(unsafe { (m.FPDFTextObj_GetTextRenderMode)(l.obj) }, 3 | 7) { continue }
        let (raw, fixed) = read.read(l.obj);
        let font = d.font_of(l.obj);
        let own = d.drawn(font);
        let mut k = 0;
        let mut text = String::new();
        for c in raw.chars() {
            let c = if c as u32 >= 0x10000 { k += 1; math.get(&l.obj).and_then(|v| v.get(k - 1).copied().flatten()).filter(|c| *c != 0).map_or(c, mark) } else { c };
            match c {
                // PDFium satır sonundaki tireyi özel bir işaretle verir.
                '\u{2}' | '\u{fffe}' | '\u{ad}' => text.push('-'),
                '\0'..='\u{1f}' | '\u{ffff}' => {}
                ' ' | '\u{a0}' => if !text.ends_with(' ') { text.push(' ') },
                _ => text.push(c)
            }
        }
        if let Some(o) = &own { text = text.chars().map(|c| if ('!'..='\u{ff}').contains(&c) && o.unnamed.contains(&(c as u32)) { mark(c as u32) } else { c }).collect() }
        if text.is_empty() { silent.push(l); continue }
        let pt0 = d.font_size(l.obj);
        // Bazı programlar yazıyı eksi boyla ve ters çevrilmiş ölçekle yazar; ikisi birbirini götürür.
        let mt = mul(mul(l.out, d.matrix(l.obj).unwrap_or(ONE)), if pt0 < 0.0 { [-1.0, 0.0, 0.0, -1.0, 0.0, 0.0] } else { ONE });
        let pt = pt0.abs();
        let w = mt[0].hypot(mt[1]);
        let tall = (mt[0] * mt[3] - mt[1] * mt[2]).abs() / if w != 0.0 { w } else { 1.0 };
        let size = pt * tall;
        if !(size > 0.5 && w > 0.0) { continue }
        let f = book.get(font);
        let dot = if fixed { d.dotted(font) } else { None };
        let [r, g, b, alpha] = d.fill_color(l.obj);
        let rect = seen_rect(d, l).unwrap_or(Rect { x: mt[4], y: mt[5] - size, w: 0.0, h: size });
        let is_blank = text.chars().all(blank);
        let chars: Vec<char> = text.chars().collect();
        // Bazı harflerin (matematik simgeleri) genişliği bilinmez; onlarda çizimin kendisi ölçülür.
        let ink = if !is_blank && (chars.len() > 1 || book.width(font, chars[0]) <= 0.0) { rect.x + rect.w } else { 0.0 };
        let natural = chars.iter().map(|&c| book.real(font, c, dot, own.as_deref())).sum::<f64>() * pt * w;
        let tail = chars.iter().rev().take_while(|c| blank(**c)).count();
        let inner = natural - tail as f64 * book.width(font, ' ') * pt * w;
        // Harf aralığı açılmış başlıklar, düzenlenince de açık kalır. Aralığında boşluk olan yazıda fazlalık çoğu zaman sözcük arasıdır; yalnızca büyük harfli başlıkta harf aralığı sayılır.
        let spaced = trim(&text).contains(' ');
        // Genişliği bilinmeyen harf varken artan yer harf aralığı sayılmaz.
        let odd = chars.iter().any(|&c| !blank(c) && book.real(font, c, dot, own.as_deref()) <= 0.0);
        let track = if !odd && chars.len() - tail > 2 && ink != 0.0 && (!spaced || text == text.replace('i', "İ").to_uppercase()) { (ink - mt[4] - inner) / (chars.len() - tail - 1) as f64 } else { 0.0 };
        let angle = if mt[1].abs() < 0.02 * w && mt[0] > 0.0 && mt[3] < 0.0 { 0.0 } else { let a = round(mt[1].atan2(mt[0]) * 180.0 / std::f64::consts::PI); if a != 0.0 { a } else { 180.0 } };
        let slant = f.italic || (mt[2] / if mt[3] != 0.0 { mt[3] } else { 1.0 }).abs() > 0.12;
        let stretch = round2(w / tall);
        let style = RunStyle { drawn: own.as_ref().map(|o| o.family.clone()), source: out.len() as i64, family: None, near: f.near.clone(), size: round2(size), color: [r, g, b], bold: f.bold, italic: slant, stretch, track: if track.abs() > size * 0.04 && track > 0.0 && track < size { round2(track) } else { 0.0 }, rise: None };
        let mode = unsafe { (m.FPDFTextObj_GetTextRenderMode)(l.obj) };
        let key = format!("{} {} {} {:?} {stretch} {slant} {}", f.name, style.bold, style.size, style.color, mode.max(0));
        out.push(Piece { leaf: *l, text, x: mt[4], end: if ink != 0.0 { ink } else { mt[4] + natural }, base: mt[5], size, style, key, font, name: f.name.clone(), alpha, angle, m: mt, blank: is_blank, rect, fixed, pt, loose: if ink != 0.0 { ink - mt[4] - inner } else { 0.0 }, part: None, echo: vec![] });
    }
    measured(&book, &mut out);
    for l in silent {
        let (Some(r), font) = (seen_rect(d, l), d.font_of(l.obj)) else { continue };
        let far = |p: &Piece| (r.x - p.rect.x).hypot(r.y - p.rect.y) / p.size;
        let twin = out.iter_mut().filter(|p| !p.blank && p.font == font && (r.w - p.rect.w).abs() < 0.05 * p.size && (r.h - p.rect.h).abs() < 0.05 * p.size && far(p) < 0.3).min_by(|a, b| far(a).total_cmp(&far(b)));
        if let Some(p) = twin { p.echo.push(Echo { leaf: *l, dx: r.x - p.rect.x, dy: r.y - p.rect.y, color: d.fill_color(l.obj) }) }
    }
    for p in &mut out { if !p.echo.is_empty() { p.key += &format!(" x{}", p.echo.len()) } }
    out
}
/// Yazının iki parçası arasından geçen tablo çizgisi.
fn walled(walls: &[Bar], base: f64, size: f64, from: f64, to: f64) -> bool { to - from > 0.1 * size && walls.iter().any(|w| w.at > from - 0.15 * size && w.at < to + 0.15 * size && w.a < base - 0.3 * size && w.b > base - 0.3 * size) }
/// Tek nesnede birkaç hücre yazılmışsa nesne hücrelere bölünür; belgede ancak düzenlenince ayrılır (`detach`). Karekod tipinde harfler gerçek harf değildir; bölünmez.
fn cut(d: &Belge, tp: H, pieces: &mut Vec<Piece>, walls: &[Bar], to_user: M6) -> Vec<usize> {
    let m = d.m;
    let all: Vec<usize> = (0..pieces.len()).collect();
    let wide: Vec<usize> = all.iter().copied().filter(|&i| { let p = &pieces[i]; p.angle == 0.0 && !p.blank && len16(trim(&p.text)) > 1 && !p.text.chars().any(|c| ('\u{80}'..='\u{9f}').contains(&c)) && (p.loose > 0.8 * p.size || walls.iter().any(|w| w.at > p.x + 0.3 * p.size && w.at < p.end - 0.3 * p.size && w.a < p.base - 0.3 * p.size && w.b > p.base - 0.3 * p.size)) }).collect();
    if wide.is_empty() { return all }
    let book = Book::new(d);
    let mut chars: HashMap<H, Vec<i32>> = wide.iter().map(|&i| (pieces[i].leaf.obj, vec![])).collect();
    unsafe { for i in 0..(m.FPDFText_CountChars)(tp) { if let Some(l) = chars.get_mut(&(m.FPDFText_GetTextObject)(tp, i)) { l.push(i) } } }
    let to_seen = inv(to_user);
    let mut split: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in wide {
        let p = pieces[i].clone();
        let list: Vec<i32> = chars[&p.leaf.obj].iter().copied().filter(|&i| { let c = unsafe { (m.FPDFText_GetUnicode)(tp, i) }; c > 32 && c != 0xa0 && !(0xdc00..=0xdfff).contains(&c) }).collect();
        let text: Vec<char> = p.text.chars().collect();
        if list.len() != text.iter().filter(|c| !blank(**c)).count() { continue }
        let own = d.drawn(p.font);
        let dot = if p.fixed { d.dotted(p.font) } else { None };
        let scale = p.pt * p.m[0].hypot(p.m[1]);
        let mut k = 0;
        let glyphs: Vec<Option<Glyph>> = text.iter().map(|&c| {
            if blank(c) { return None }
            let (mut x, mut y) = (0.0, 0.0);
            let ok = unsafe { (m.FPDFText_GetCharOrigin)(tp, list[k], &mut x, &mut y) } != 0;
            k += 1;
            let [x, y] = if ok { put(to_seen, x, y) } else { [f64::NAN; 2] };
            Some(Glyph { c, x, y, end: x + book.real(p.font, c, dot, own.as_deref()) * scale })
        }).collect();
        let seen: Vec<Glyph> = glyphs.iter().flatten().copied().collect();
        // Birleşik harf (ﬁ) iki harf okunur ama tek yerdedir; öyle bir nesne bölünemez.
        if seen.iter().enumerate().any(|(i, g)| if i > 0 { g.x.is_nan() || g.x <= seen[i - 1].x + 0.01 * p.size } else { !g.x.is_finite() }) { continue }
        let gaps: Vec<f64> = seen.windows(2).map(|w| w[1].x - w[0].end).collect();
        let usual = sorted(gaps.iter().copied().filter(|g| *g > 0.15 * p.size).collect());
        let middle = if usual.len() > 3 { usual[usual.len() >> 1] } else { f64::INFINITY };
        // Boşluk tuşuyla açılmış ara (boşluk genişliğinin tam katı) yazının kendisidir; sütun arası sayılmaz. PDFium art arda boşlukları tek okur.
        let space = book.width(p.font, ' ') * scale;
        let at: Vec<bool> = gaps.iter().enumerate().map(|(i, &full)| {
            let g = if space > 0.0 && full < 10.0 * p.size && (full / space - round(full / space)).abs() < 0.03 { 0.0 } else { full };
            g > 2.4 * p.size || g > 1.35 * p.size && g > 2.5 * middle || walled(walls, p.base, p.size, seen[i].end, seen[i + 1].x)
        }).collect();
        if !at.contains(&true) { continue }
        let mut parts: Vec<(String, Vec<Glyph>)> = vec![Default::default()];
        let mut n = 0;
        for (i, g) in glyphs.iter().enumerate() {
            if let Some(g) = g { if n > 0 && at[n - 1] { parts.push(Default::default()) } n += 1; parts.last_mut().unwrap().1.push(*g) }
            parts.last_mut().unwrap().0.push(text[i]);
        }
        let of = parts.len();
        split.insert(i, parts.into_iter().map(|(text, glyphs)| {
            let (x, end) = (glyphs[0].x, glyphs[glyphs.len() - 1].end);
            let inner = sorted(glyphs.windows(2).map(|w| w[1].x - w[0].end).collect());
            let track = if inner.len() > 1 && inner[inner.len() >> 1] > 0.04 * p.size { round2(inner[inner.len() >> 1]) } else { 0.0 };
            pieces.push(Piece { text: trim(&text).into(), x, end, m: [p.m[0], p.m[1], p.m[2], p.m[3], x, p.base], rect: Rect { x, w: end - x, ..p.rect }, style: RunStyle { source: pieces.len() as i64, track, ..p.style.clone() }, loose: 0.0, part: Some(Part { whole: i, of, glyphs }), echo: vec![], ..p.clone() });
            pieces.len() - 1
        }).collect());
    }
    all.into_iter().flat_map(|i| split.remove(&i).unwrap_or(vec![i])).collect()
}

macro_rules! re { ($n:ident, $s:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); } }
re!(BULLET, r"^([•▪■●○◦‣·*–-]|[\u{f000}-\u{f0ff}]|[0-9]{1,2}-|\(?([0-9]{1,2}|[a-zA-Z])[.)])$");
re!(STARTS, r"^\s*([•▪‣-]|[0-9]+[.)])\s");
// Sayı, birimli sayı, iki nokta ya da çizgi: tablo değeri.
re!(FIGURE, r"^(?:[^\p{L}0-9]*[0-9][0-9.,:/%+\-–— ]*(?:\s?\p{L}{1,4}\.?|[₺$€£°])?|[:—–-])$");
fn bullet(s: &str) -> bool { BULLET.is_match(trim(s)) }

/// Üst ve alt simgeler (x², H₁, 25°) yanındaki yazının satırına katılır; üst üste duran kesirlere dokunulmaz.
fn scripts(s: &mut [Piece], rows: &mut Vec<Vec<usize>>, walls: &[Bar]) {
    let mut small: Vec<usize> = rows.iter().flatten().copied().filter(|&i| !s[i].blank).collect();
    small.sort_by(|&a, &b| s[a].x.total_cmp(&s[b].x));
    fn size_of(s: &[Piece], r: &[usize]) -> f64 { high(r.iter().map(|&i| s[i].size)) }
    fn host_of(s: &[Piece], rows: &[Vec<usize>], walls: &[Bar], i: usize) -> Option<usize> {
        let p = &s[i];
        rows.iter().position(|r| {
            let size = size_of(s, r);
            p.size <= 0.85 * size && (s[r[0]].base - p.base).abs() <= 0.6 * size && !r.contains(&i) && r.iter().any(|&q| { let q = &s[q]; !q.blank && q.x < p.x && p.x - q.end > -0.2 * size && p.x - q.end < 0.35 * size && !walled(walls, p.base, p.size, q.end, p.x) })
        })
    }
    for &i in &small {
        let Some(host) = host_of(s, rows, walls, i) else { continue };
        let p = &s[i];
        let big = size_of(s, &rows[host]);
        // Alt alta satırların simgeleri kesir değildir: üstteki ve alttaki kendi satırının yazısına bitişiktir.
        if small.iter().any(|&k| { let q = &s[k]; k != i && q.style.rise.unwrap_or(0.0) == 0.0 && q.size <= 0.85 * big && (q.base - p.base).abs() > 0.3 * p.size && (q.base - p.base).abs() < 2.4 * p.size && q.x < p.end - 0.2 * p.size && q.end > p.x + 0.2 * p.size && host_of(s, rows, walls, k).is_none_or(|h| h == host) }) { continue }
        let rise = round2(s[rows[host][0]].base - p.base);
        for r in rows.iter_mut() { r.retain(|&k| k != i) }
        s[i].style.rise = Some(rise);
        s[i].key += &format!(" {rise}");
        rows[host].push(i);
    }
    rows.retain(|r| !r.is_empty());
}
/// Satır madde işaretiyle başlıyorsa işaretten sonraki yazının işarete uzaklığı.
fn hang_of(s: &[Piece], l: &Line) -> f64 {
    let mut text = String::new();
    for (i, &k) in l.pieces.iter().enumerate() {
        let p = &s[k];
        text += &p.text;
        if !bullet(&text) { return 0.0 }
        let Some(next) = l.pieces[i + 1..].iter().map(|&q| &s[q]).find(|q| !q.blank) else { return 0.0 };
        if next.x - p.end > 0.15 * p.size || p.text.ends_with(blank) || s[l.pieces[i + 1]].blank { return next.x - l.x }
    }
    0.0
}
fn read_lines(s: &mut [Piece], list: &[usize], walls: &[Bar]) -> Vec<Line> {
    let mut flat: Vec<usize> = list.iter().copied().filter(|&i| s[i].angle == 0.0).collect();
    flat.sort_by(|&a, &b| s[a].base.total_cmp(&s[b].base).then(s[a].x.total_cmp(&s[b].x)));
    let mut rows: Vec<Vec<usize>> = vec![];
    for i in flat {
        let from = rows.len().saturating_sub(4);
        match rows[from..].iter_mut().rfind(|r| (s[r[0]].base - s[i].base).abs() <= 0.18 * s[r[0]].size.min(s[i].size)) { Some(r) => r.push(i), None => rows.push(vec![i]) }
    }
    scripts(s, &mut rows, walls);
    let s = &*s;
    let crossed = |p: &Piece, w: &Bar| {
        if p.blank || w.a >= p.base - 0.3 * p.size || w.b <= p.base - 0.3 * p.size { return false }
        let inside = |x: f64, end: f64, by: f64| w.at > x + by * p.size && w.at < end - by * p.size;
        match &p.part { Some(q) => q.glyphs.iter().any(|g| inside(g.x, g.end, 0.1)), None => !trim(&p.text).contains(blank) && p.loose < 0.3 * p.size && inside(p.x, p.end, 0.2) }
    };
    let mut lines: Vec<Line> = vec![];
    for mut row in rows {
        row.sort_by(|&a, &b| s[a].x.total_cmp(&s[b].x));
        let (first, last) = (&s[row[0]], &s[row[row.len() - 1]]);
        // Sözcüklerin içinden geçip duran ızgara tablo değil, yazının arkasındaki süstür. Hücresinden taşan tek sözcük tabloyu bozmaz.
        let mut hits: HashMap<usize, usize> = HashMap::new();
        for w in walls { if row.iter().any(|&p| crossed(&s[p], w)) { *hits.entry(w.net).or_default() += 1 } }
        hits.retain(|net, n| *n > 1 && *n * 3 >= walls.iter().filter(|w| w.net == *net && w.at > first.x && w.at < last.end && w.a < first.base && w.b > first.base - first.size).count());
        let own: Vec<Bar> = walls.iter().copied().filter(|w| !hits.contains_key(&w.net)).collect();
        let close = |now: &mut Vec<usize>, lines: &mut Vec<Line>| {
            while now.last().is_some_and(|&i| s[i].blank) { now.pop(); }
            if now.is_empty() { return }
            // Yanlış yerden bölünmüş nesne yeniden bütün olur.
            let all = std::mem::take(now);
            let list: Vec<usize> = all.iter().filter_map(|&i| {
                let p = &s[i];
                let Some(part) = &p.part else { return Some(i) };
                let twins: Vec<usize> = all.iter().copied().filter(|&q| s[q].part.as_ref().is_some_and(|x| x.whole == part.whole)).collect();
                if p.style.rise.unwrap_or(0.0) != 0.0 || twins.len() < part.of { Some(i) } else if part.glyphs[0].x == low(twins.iter().map(|&q| s[q].x)) { Some(part.whole) } else { None }
            }).collect();
            let at = |i: usize| &s[i];
            let main = list.iter().copied().find(|&i| !at(i).blank && at(i).style.rise.unwrap_or(0.0) == 0.0).unwrap_or(list[0]);
            lines.push(Line { x: at(list[0]).x, end: high(list.iter().map(|&i| at(i).end)), base: at(main).base, size: high(list.iter().map(|&i| at(i).size)), pieces: list });
        };
        // İki yana yaslı satırda sözcük araları hep geniştir; bunlar sütun arası sanılmaz.
        let gaps = sorted(row.windows(2).map(|w| (s[w[1]].x - s[w[0]].end, s[w[0]].size)).filter(|g| g.0 > 0.15 * g.1).map(|g| g.0).collect());
        let usual = if gaps.len() > 2 && gaps[gaps.len() - 1] < 1.3 * gaps[0] { gaps[0] } else { 0.0 };
        let mut now: Vec<usize> = vec![];
        let mut end = 0.0;
        for i in row {
            let p = &s[i];
            if now.is_empty() && p.blank { continue }
            if let Some(&l) = now.last() {
                let big = p.size.max(s[l].size);
                // Madde işareti ya da numara, yazısından ayrılmaz.
                let mark = now.len() < 5 && bullet(&now.iter().map(|&q| s[q].text.as_str()).collect::<String>());
                let before = now.iter().rev().map(|&q| &s[q]).find(|q| !q.blank).map_or(0.0, |q| q.end);
                if p.x - end > (if mark { 3.5 } else { 1.05 } * big).max((if usual < 1.05 * big { 2.6 } else { 1.4 } * usual).min(2.4 * big)) || !p.blank && walled(&own, p.base, p.size, before, p.x) { close(&mut now, &mut lines); now.clear(); if p.blank { continue } }
            }
            now.push(i);
            end = if now.len() == 1 { p.end } else { f64::max(end, p.end) };
        }
        close(&mut now, &mut lines);
    }
    lines
}

const GAP: f64 = 0.26;
/// Satırın parçaları, aynı görünenler birleşmiş olarak.
fn runs_of(s: &[Piece], line: &Line) -> Vec<EditRun> {
    let list = &line.pieces;
    let mut runs: Vec<(EditRun, &str)> = vec![];
    let gaps = sorted(list.windows(2).filter(|w| s[w[0]].text.chars().count() == 1).map(|w| s[w[1]].x - s[w[0]].end).collect());
    let usual = if gaps.len() > 3 { gaps[gaps.len() >> 2].max(0.0) } else { 0.0 };
    let mut before: Option<&Piece> = None;
    for (i, &k) in list.iter().enumerate() {
        let p = &s[k];
        // Kalın görünsün diye üst üste iki kez yazılmış harfler bir kez okunur.
        if before.is_some_and(|b| p.text == b.text && (p.x - b.x).abs() < 0.12 * p.size) { continue }
        let n = runs.len();
        if let (Some((last, _)), Some(b)) = (runs.last_mut(), before) {
            if p.x - b.end > 0.15 * p.size + usual && !last.text.ends_with(blank) && !p.text.starts_with(blank) { last.text.push(' ') }
            if n == 1 && !p.blank && bullet(&last.text) && let Some(from) = list[..i].iter().rev().map(|&q| &s[q]).find(|q| !q.blank) { last.text = trim_end(&last.text).to_string() + &" ".repeat(round((p.x - from.end) / (GAP * p.size)).max(1.0) as usize) }
        }
        let text = if runs.last().is_some_and(|l| l.0.text.ends_with(blank)) { p.text.trim_start_matches(blank) } else { &p.text };
        match runs.last_mut() {
            Some((l, key)) if *key == p.key || p.blank => l.text += text,
            _ => { let mut style = p.style.clone(); if usual > 0.05 * p.size && style.track == 0.0 { style.track = round2(usual) } runs.push((EditRun { text: text.into(), style }, &p.key)) }
        }
        before = Some(p);
    }
    let mut runs: Vec<EditRun> = runs.into_iter().map(|r| r.0).collect();
    if let Some(l) = runs.last_mut() { l.text = trim_end(&l.text).into() }
    runs
}
fn flat_text(runs: &[EditRun]) -> String { runs.iter().map(|r| r.text.as_str()).collect() }

fn boxes(s: &[Piece], lines: Vec<Line>, paths: &[Rect], r: &Rules) -> Vec<Vec<Line>> {
    // Tablonun yatay çizgisi satırları ayırır. Yazının altı çizili olabilir; o çizgi yazıdan geniş değildir.
    let rules: Vec<(f64, f64, f64)> = paths.iter().flat_map(|r| { let v = if r.h < 3.0 { vec![r.y] } else { vec![r.y, r.y + r.h] }; v.into_iter().map(|y| (y, r.x, r.x + r.w)) }).collect();
    // Tablo çizgisi, üstündeki başlıktan dar olsa da alttaki satırı ondan ayırır. Harflerin hemen altındaki çizgi alt çizgidir.
    let parted = |a: &Line, b: &Line| r.across.iter().any(|r| {
        if r.at <= a.base || r.at >= b.base - 0.4 * b.size { return false }
        let (from, to) = (a.x.max(b.x), a.end.min(b.end));
        if r.grid { return r.b.min(to) - r.a.max(from) > 0.5 * (to - from) }
        r.at > a.base + 0.3 * a.size && r.a < b.x + 1.0 && r.b > b.end - 1.0 && !((r.a - a.x).abs() < 2.0 && (r.b - a.end).abs() < 2.0 && r.at < a.base + 0.45 * a.size)
    });
    let ruled = |a: &Line, b: &Line| parted(a, b) || rules.iter().any(|&(y, x, end)| y > a.base && y < b.base - 0.4 * b.size && x < a.x.min(b.x) - 1.0 && end > a.end.max(b.end) + 1.0);
    // Çizgisiz tablo: alt alta iki satırda da yan yana yazılar ve aynı sütunda birer sayı varsa hücreler birleşmez.
    struct Row { base: f64, list: Vec<usize>, figures: Vec<usize> }
    let mut rows: Vec<Row> = vec![];
    let mut row_of = vec![0; lines.len()];
    let mut order: Vec<usize> = (0..lines.len()).collect();
    order.sort_by(|&a, &b| lines[a].base.total_cmp(&lines[b].base));
    for &i in &order {
        let l = &lines[i];
        if rows.last().is_none_or(|r| l.base - r.base > 0.18 * l.size) { rows.push(Row { base: l.base, list: vec![], figures: vec![] }) }
        row_of[i] = rows.len() - 1;
        let r = rows.last_mut().unwrap();
        r.list.push(i);
        if FIGURE.is_match(trim(&l.pieces.iter().map(|&p| s[p].text.as_str()).collect::<String>())) { r.figures.push(i) }
    }
    // Aralarından ortak bir dikey çizgi geçiyorsa hücreleri çizgiler belirler; iki satır aynı hücrededir.
    let celled = |list: &[usize], to: f64| { let (from, end) = (low(list.iter().map(|&i| lines[i].end)), high(list.iter().map(|&i| lines[i].x))); r.walls.iter().any(|w| w.at > from && w.at < end && w.a < lines[list[0]].base && w.b > to) };
    let tabled = |a: usize, b: usize| { let (p, q) = (&rows[row_of[a]], &rows[row_of[b]]); p.list.len() > 1 && q.list.len() > 1 && p.figures.iter().any(|&x| q.figures.iter().any(|&y| lines[x].x < lines[y].end && lines[y].x < lines[x].end)) && !celled(&p.list, lines[b].base) };
    let mut open: Vec<(Vec<usize>, f64)> = vec![];
    order.sort_by(|&a, &b| lines[a].base.total_cmp(&lines[b].base).then(lines[a].x.total_cmp(&lines[b].x)));
    for i in order {
        let l = &lines[i];
        let mut best: Option<usize> = None;
        for (k, (list, usual)) in open.iter().enumerate() {
            let j = list[list.len() - 1];
            let last = &lines[j];
            let pitch = l.base - last.base;
            let big = l.size.max(last.size);
            if pitch < 0.6 * big || pitch > 1.75 * big || *usual != 0.0 && pitch > usual * 1.3 || big / l.size.min(last.size) > 1.36 { continue }
            if l.x > last.end || l.end < last.x || ruled(last, l) || tabled(j, i) { continue }
            let left = low(list.iter().map(|&x| lines[x].x));
            let alone = list.len() == 1;
            let hang = if alone { hang_of(s, last) } else { 0.0 };
            let near = (l.x - left).abs() < 0.5 * big || (l.x - last.x).abs() < 0.5 * big || (l.x + l.end - (last.x + last.end)).abs() < big || (l.end - last.end).abs() < 0.5 * big
                || hang > 0.0 && (l.x - last.x - hang).abs() < 0.5 * big || alone && last.x > l.x && last.x - l.x < 4.0 * big && last.end - last.x > 12.0 * big;
            if near && best.is_none_or(|b| last.base > lines[*open[b].0.last().unwrap()].base) { best = Some(k) }
        }
        // Aynı hizadaki iki satır (iki sütun) tek kutuya girmez.
        match best { Some(k) => { let b = &mut open[k]; let by = l.base - lines[b.0[b.0.len() - 1]].base; b.1 = if b.1 != 0.0 { b.1.max(by) } else { by }; b.0.push(i) } None => open.push((vec![i], 0.0)) }
    }
    open.into_iter().map(|b| b.0.into_iter().map(|i| lines[i].clone()).collect()).collect()
}
fn alike(a: &RunStyle, b: &RunStyle) -> bool { a.bold == b.bold && (a.size - b.size).abs() < 0.1 * a.size && a.color == b.color }
fn cut16(t: String, n: usize) -> String { let mut k = 0; t.chars().take_while(|c| { k += c.len_utf16(); k <= n }).collect() }
fn view(s: &[Piece], lines: &[Line], index: usize) -> EditBlock {
    let (x, end) = (low(lines.iter().map(|l| l.x)), high(lines.iter().map(|l| l.end)));
    let slack = 0.35 * lines[0].size;
    let all = |f: &dyn Fn(&Line) -> bool| lines.len() > 1 && lines.iter().all(f);
    let hangs: Vec<f64> = lines.iter().map(|l| hang_of(s, l)).collect();
    // Madde işaretli paragrafın alt satırları, işaretin değil yazının hizasındadır.
    let edge = |l: &Line| l.x - x < slack || lines.iter().zip(&hangs).any(|(q, h)| *h > 0.0 && (l.x - q.x - h).abs() < slack);
    let n = lines.len();
    let full = n > 2 && lines[..n - 1].iter().filter(|l| end - l.end < slack).count() as f64 >= (n - 1) as f64 * 0.6 && lines[1..].iter().all(edge);
    let align = if full && lines[..n - 1].iter().all(|l| end - l.end < 0.06 * l.size || end - l.end > 2.0 * l.size) { Align::Justify } else if all(&edge) { Align::Left } else if all(&|l| end - l.end < slack) { Align::Right } else if all(&|l| (l.x + l.end - x - end).abs() < slack * 2.0) { Align::Center } else { Align::Left };
    let (top, bottom) = (low(lines.iter().map(|l| l.base - 0.95 * l.size)), high(lines.iter().map(|l| l.base + 0.27 * l.size)));
    let runs: Vec<Vec<EditRun>> = lines.iter().map(|l| runs_of(s, l)).collect();
    fn main(l: &[EditRun], last: bool) -> &RunStyle { let mut flat = l.iter().filter(|q| q.style.rise.unwrap_or(0.0) == 0.0); &(if last { flat.next_back() } else { flat.next() }).unwrap_or(&l[0]).style }
    let mut rest: Option<f64> = None;
    let mut out: Vec<EditLine> = vec![];
    for (i, l) in lines.iter().enumerate() {
        let hang = hangs[i];
        let from = rest.or((hang != 0.0).then_some(l.x + hang));
        let soft = i + 1 < n && {
            let (next, t) = (&lines[i + 1], flat_text(&runs[i + 1]));
            let word = len16(t.split(' ').next().unwrap_or("")) as f64 * next.size * 0.5;
            alike(main(&runs[i], true), main(&runs[i + 1], false)) && l.end + word + 0.25 * l.size > end && from.map_or(next.x - x < slack, |f| (next.x - f).abs() < slack) && hangs[i + 1] == 0.0 && !STARTS.is_match(&t)
        };
        rest = if soft { from } else { None };
        out.push(EditLine { runs: runs[i].clone(), hang: (hang != 0.0).then_some(hang), rect: Rect { x: l.x, y: l.base - 0.95 * l.size, w: l.end - l.x, h: 1.22 * l.size }, base: l.base, soft });
    }
    // Paragraf arası boşluk, satır aralığını büyütmesin.
    let steps: Vec<(f64, bool)> = lines.windows(2).zip(&out).map(|(w, o)| (w[1].base - w[0].base, o.soft)).collect();
    let some = steps.iter().any(|s| s.1);
    let inner = sorted(steps.iter().filter(|s| !some || s.1).map(|s| s.0).collect());
    let pitch = if inner.is_empty() { lines[0].size * 1.2 } else { inner[inner.len() >> 1] };
    let mut fonts: Vec<String> = vec![];
    for &p in lines.iter().flat_map(|l| &l.pieces) { if !fonts.contains(&s[p].name) { fonts.push(s[p].name.clone()) } }
    let guard = cut16(format!("{}@{},{}", out.iter().map(|l| flat_text(&l.runs)).collect::<Vec<_>>().join("\n"), round(x) as i64, round(top) as i64), 400);
    EditBlock { index, guard, kind: BlockKind::Text, rect: Rect { x, y: top, w: end - x, h: bottom - top }, angle: 0.0, lines: out, align, pitch, fonts, nested: lines.iter().any(|l| l.pieces.iter().any(|&p| !s[p].leaf.form.is_null())), room: None }
}
/// Tek satırlık yazı sayfanın sağ boşluğuna, yanındaki yazıya ya da tablo çizgisine kadar uzar.
fn make_room(blocks: &mut [Block], paths: &[Rect], walls: &[Bar], w: f64) {
    let rects: Vec<Rect> = blocks.iter().map(|b| b.view.rect).collect();
    let is = |b: &Block| b.view.kind == BlockKind::Text && b.view.angle == 0.0;
    let texts: Vec<Rect> = blocks.iter().filter(|b| is(b)).map(|b| b.view.rect).collect();
    let edge = (w - 8.0).min(high(texts.iter().map(|r| r.x + r.w)).max(w - low(texts.iter().map(|r| r.x)).max(8.0)));
    for (i, b) in blocks.iter_mut().enumerate().filter(|b| is(b.1)) {
        let r = rects[i];
        let first = &b.view.lines[0];
        let size = first.runs.first().map_or(12.0, |r| r.style.size);
        let beside = |q: &Rect| q.x >= r.x + r.w - 1.0 && (q.y + q.h).min(r.y + r.h) - q.y.max(r.y) > 0.4 * q.h.min(r.h);
        let line = first.base - 0.3 * size;
        let stop = low(rects.iter().enumerate().filter(|(k, q)| *k != i && beside(q)).map(|(_, q)| q.x - 0.4 * size).chain(paths.iter().filter(|q| q.w < 4.0 && q.h > 0.6 * size && beside(q)).map(|q| q.x - 0.3 * size)).chain(walls.iter().filter(|q| q.at >= r.x + r.w - 1.0 && q.a < line && q.b > line).map(|q| q.at - 0.3 * size)));
        b.view.room = Some(r.w.max(edge.min(stop) - r.x));
    }
}
fn sheet(d: &Belge, page: H, tp: H) -> Sheet {
    let (w, h) = d.size_of(page);
    let at = Space::new(d, page);
    let (o, x, y) = (at.to_page(0.0, 0.0), at.to_page(w, 0.0), at.to_page(0.0, h));
    let to_user = [(x[0] - o[0]) / w, (x[1] - o[1]) / w, (y[0] - o[0]) / h, (y[1] - o[1]) / h, o[0], o[1]];
    let mut leaves = vec![];
    walk(d, page, std::ptr::null_mut(), inv(to_user), ONE, 0, 0, &mut leaves);
    let mut pieces = read_pieces(d, tp, &leaves);
    let all: Vec<Seen> = leaves.iter().map(|l| { let kind = d.kind(l.obj); Seen { leaf: *l, kind, rect: if kind == TEXT { None } else { seen_rect(d, l) } } }).collect();
    let drawn: Vec<(&Leaf, Rect)> = all.iter().filter(|x| x.kind == PATH).filter_map(|x| Some((&x.leaf, x.rect?))).collect();
    let paths: Vec<Rect> = drawn.iter().map(|x| x.1).collect();
    let rules = if pieces.is_empty() { Rules::default() } else { read_rules(d, &drawn.iter().map(|&(l, rect)| { let m = mul(l.out, d.matrix(l.obj).unwrap_or(ONE)); Path { obj: l.obj, rect, put: Box::new(move |x, y| put(m, x, y)) } }).collect::<Vec<_>>()) };
    let list = cut(d, tp, &mut pieces, &rules.walls, to_user);
    let lines = read_lines(&mut pieces, &list, &rules.walls);
    let mut blocks: Vec<Block> = vec![];
    for lines in boxes(&pieces, lines, &paths, &rules) {
        let v = view(&pieces, &lines, blocks.len());
        let edge = v.rect.x + v.rect.w;
        let soft: Vec<&EditLine> = v.lines.iter().filter(|l| l.soft).collect();
        let tight = soft.len() > 1 && soft.iter().filter(|l| edge - l.rect.x - l.rect.w < 0.09 * l.runs[0].style.size).count() as f64 >= soft.len() as f64 * 0.6;
        blocks.push(Block { view: v, lines, leaf: None, tight });
    }
    let single = |index: usize, guard: String, kind, rect, angle, lines, pitch, fonts, form: H, leaf| Block { lines: vec![], leaf: Some(leaf), tight: false, view: EditBlock { index, guard, kind, rect, angle, lines, align: Align::Left, pitch, fonts, nested: !form.is_null(), room: None } };
    for (i, p) in pieces.iter().enumerate() { if p.angle != 0.0 && !p.blank {
        let line = EditLine { runs: vec![EditRun { text: p.text.clone(), style: p.style.clone() }], rect: p.rect, base: p.base, soft: false, hang: None };
        blocks.push(single(blocks.len(), format!("{}@{},{}", p.text, round(p.x) as i64, round(p.base) as i64), BlockKind::Text, p.rect, p.angle, vec![line], p.size * 1.2, vec![p.name.clone()], p.leaf.form, Own::Piece(i)));
    } }
    let mut cover = false;
    for (i, l) in all.iter().enumerate() {
        let Some(r) = l.rect.filter(|_| l.kind == IMAGE) else { continue };
        if r.w < 2.0 || r.h < 2.0 || r.x > w || r.y > h || r.x + r.w < 0.0 || r.y + r.h < 0.0 { continue }
        if r.w * r.h > 0.8 * w * h { cover = true; continue }
        blocks.push(single(blocks.len(), format!("resim@{},{},{}", round(r.x) as i64, round(r.y) as i64, round(r.w) as i64), BlockKind::Image, r, 0.0, vec![], 0.0, vec![], l.leaf.form, Own::All(i)));
    }
    // Parça parça taranmış ya da yazıları çizgiye çevrilmiş sayfa da taranmış sayılır.
    let images: Vec<Rect> = blocks.iter().filter(|b| b.view.kind == BlockKind::Image).map(|b| b.view.rect).collect();
    let area: f64 = images.iter().map(|r| r.w * r.h).sum();
    make_room(&mut blocks, &paths, &rules.walls, w);
    let scanned = pieces.iter().filter(|p| !p.blank).count() < 3 && (cover || area > 0.6 * w * h || all.iter().filter(|l| l.kind == PATH).count() > 60 || images.len() > 15);
    Sheet { blocks, pieces, to_user, w, h, all, scanned, joined: HashSet::new() }
}
/// Birleşik harf (ﬁ) iki harf okunur ama ikisi de aynı noktadadır.
fn joined(d: &Belge, tp: H) -> HashSet<(H, char)> {
    let m = d.m;
    let list: Vec<(H, char, [f64; 2])> = (0..unsafe { (m.FPDFText_CountChars)(tp) }).filter_map(|i| unsafe {
        let (o, c) = ((m.FPDFText_GetTextObject)(tp, i), char::from_u32((m.FPDFText_GetUnicode)(tp, i))?);
        let (mut x, mut y) = (0.0, 0.0);
        (!o.is_null() && !blank(c) && (m.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y) != 0).then_some((o, c, [x, y]))
    }).collect();
    let same = |a: usize, b: usize| list.get(a).zip(list.get(b)).is_some_and(|(p, q)| p.0 == q.0 && p.2 == q.2);
    let (inside, alone): (Vec<usize>, Vec<usize>) = (0..list.len()).partition(|&i| i > 0 && same(i, i - 1) || same(i, i + 1));
    let key = |i: usize| (d.font_of(list[i].0), list[i].1);
    if inside.is_empty() { return HashSet::new() }
    let alone: HashSet<(H, char)> = alone.into_iter().map(key).collect();
    inside.into_iter().map(key).filter(|k| !alone.contains(k)).collect()
}
impl Belge {
    pub fn edit_page(&self, index: usize) -> R<EditPage> {
        self.with_text(index, |page, tp| {
            let s = sheet(self, page, tp);
            let mut glyphs: Vec<Glyphs> = vec![];
            for p in &s.pieces { if let Some(g) = self.drawn(p.font) && !glyphs.iter().any(|x| x.family == g.family) { glyphs.push(Glyphs { family: g.family.clone(), data: Bytes(g.data.clone()) }) } }
            Ok(EditPage { blocks: s.blocks.into_iter().map(|b| b.view).collect(), scanned: s.scanned, families: families().to_vec(), glyphs })
        })
    }
}

/// Aynı yazı tipi nesnesiyle yazılan parça. `code`: harf yerine yazılacak numara.
struct Ink { font: H, text: String, code: Option<u32> }
/// Aynı yazı tipinin parçalarını bir araya getiren ad. Adsız tiplerde (Type 3) kalınlığa bakılır.
fn kin(d: &Belge, name: &str, font: H) -> String { if name.is_empty() { format!("#{}", unsafe { (d.m.FPDFFont_GetWeight)(font) }) } else { name.into() } }
/// Harflerin ölçüsünü bilen ve sayfaya yazabilen yazı tipi. `piece`: belgedeki kaynağı; yoksa `fresh` yeni gömülen tiptir.
struct Pen { piece: Option<usize>, fresh: H, widths: RefCell<HashMap<char, f64>>, space: bool, slant: bool }
struct Source { font: H, name: String, near: String, bold: bool, italic: bool, m: M6, size: f64, color: [u32; 3], outline: Outline, echo: Vec<Echo> }
/// Belgedeki bir yazı tipi birkaç parça hâlinde gömülmüş olabilir; harf hangisindeyse o kullanılır.
struct Pens<'a> {
    d: &'a Belge, page: H, list: Vec<Source>,
    made: RefCell<HashMap<String, Rc<Pen>>>, wanted: RefCell<HashMap<String, BTreeSet<u32>>>, faces: RefCell<HashMap<String, Rc<Face>>>,
    known: HashMap<H, HashSet<char>>, twins: HashMap<String, Vec<H>>, tried: RefCell<HashMap<(H, char), bool>>, dots: RefCell<HashMap<H, Option<Dotted>>>, marks: RefCell<HashMap<H, Option<Rc<Drawn>>>>, others: RefCell<HashMap<H, Rc<HashMap<char, (u32, f64)>>>>
}
impl<'a> Pens<'a> {
    fn new(d: &'a Belge, page: H, s: &Sheet) -> Pens<'a> {
        let (mut known, mut twins): (HashMap<H, HashSet<char>>, HashMap<String, Vec<H>>) = Default::default();
        for p in &s.pieces {
            let own = d.drawn(p.font);
            known.entry(p.font).or_default().extend(p.text.chars().filter(|&c| (c as u32) < 0x10000 && (c != 'i' || !p.fixed) && !s.joined.contains(&(p.font, c)) && !own.as_ref().is_some_and(|o| drawn_code(c).is_some_and(|k| o.widths.contains_key(&k)))));
            let t = twins.entry(kin(d, &p.name, p.font)).or_default();
            if !t.contains(&p.font) { t.push(p.font) }
        }
        let list = s.pieces.iter().map(|p| Source { font: p.font, name: kin(d, &p.name, p.font), near: p.style.near.clone(), bold: p.style.bold, italic: p.style.italic, m: p.m, size: p.size, color: p.style.color, outline: Outline::of(d, p.leaf.obj), echo: p.echo.clone() }).collect();
        Pens { d, page, list, made: RefCell::default(), wanted: RefCell::default(), faces: RefCell::default(), known, twins, tried: RefCell::default(), dots: RefCell::default(), marks: RefCell::default(), others: RefCell::default() }
    }
    fn dot(&self, f: H) -> Option<Dotted> { *self.dots.borrow_mut().entry(f).or_insert_with(|| self.d.dotted(f)) }
    fn mark(&self, f: H) -> Option<Rc<Drawn>> { self.marks.borrow_mut().entry(f).or_insert_with(|| self.d.drawn(f)).clone() }
    fn knows(&self, f: H, c: char) -> bool { self.known.get(&f).is_some_and(|k| k.contains(&c)) }
    /// Adı yazılmamış harfler, harf olarak değil numarasıyla yazılır: (numara, genişlik).
    fn coded(&self, f: H, c: char) -> Option<(u32, f64)> {
        if let Some(k) = drawn_code(c).filter(|k| *k > 0 && *k < 256) && let Some(w) = self.mark(f).and_then(|m| m.widths.get(&k).copied()) { return Some((k, w)) }
        if c == 'i' && !self.knows(f, 'i') { return self.dot(f).map(|d| (d.code, d.width)) }
        if self.knows(f, c) && !blank(c) && self.d.advance(f, c as u32, 1000.0) <= 0.0 { self.others(f).get(&c).copied() } else { None }
    }
    /// Yazı tipinde aynı harf iki numarada olabilir (iText'in "ı"sı); PDFium ilkini seçer, genişliği ise ötekinde yazar. Numaralar denenerek genişliği olan bulunur.
    fn others(&self, f: H) -> Rc<HashMap<char, (u32, f64)>> {
        if let Some(v) = self.others.borrow().get(&f) { return v.clone() }
        let (d, m) = (self.d, self.d.m);
        let made: Vec<(H, u32)> = (33..256u32).filter_map(|code| unsafe {
            let o = (m.FPDFPageObj_CreateTextObj)(d.doc, f, 10.0);
            if o.is_null() { return None }
            if (m.FPDFText_SetCharcodes)(o, [code, code].as_ptr(), 2) == 0 { (m.FPDFPageObj_Destroy)(o); return None }
            (m.FPDFPageObj_Transform)(o, 1.0, 0.0, 0.0, 1.0, (code % 16 * 40) as f64, (code / 16 * 30) as f64);
            (m.FPDFPage_InsertObject)(self.page, o);
            Some((o, code))
        }).collect();
        let codes: HashMap<H, u32> = made.iter().copied().collect();
        let mut out: HashMap<char, (u32, f64)> = HashMap::new();
        unsafe {
            let tp = (m.FPDFText_LoadPage)(self.page);
            let at = |i: i32| { let (mut x, mut y) = (0.0, 0.0); (m.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y); x };
            for i in 0..(m.FPDFText_CountChars)(tp) - 1 {
                let (o, c) = ((m.FPDFText_GetTextObject)(tp, i), (m.FPDFText_GetUnicode)(tp, i));
                let Some(&code) = codes.get(&o).filter(|_| (m.FPDFText_GetTextObject)(tp, i + 1) == o && (m.FPDFText_GetUnicode)(tp, i + 1) == c) else { continue };
                let w = (at(i + 1) - at(i)) / 10.0;
                if w > 0.01 && let Some(c) = char::from_u32(c) { out.entry(c).or_insert((code, w)); }
            }
            (m.FPDFText_ClosePage)(tp);
        }
        for (o, _) in made { d.discard(self.page, o); }
        let out = Rc::new(out);
        self.others.borrow_mut().insert(f, out.clone());
        out
    }
    /// Belgenin yazı tipinde bulunmayan harf yalnızca kendi sözcüğünün tipini değiştirir; satırın kalanı belgedeki gibi kalır. Harf, birleşik biçimiyle varsa öyle yazılır.
    fn soften(&self, runs: Vec<EditRun>) -> Vec<EditRun> {
        let mut out: Vec<EditRun> = vec![];
        for r in runs {
            let st = &r.style;
            let changed = self.source(st).is_none_or(|i| st.bold != self.list[i].bold || st.italic != self.list[i].italic) || st.family.as_ref().is_some_and(|f| !f.is_empty());
            if changed || self.own(st, &r.text).is_some() { out.push(r); continue }
            for t in split_spaces(&r.text) {
                let made = if self.own(st, &t).is_some() { EditRun { text: t, style: st.clone() } } else {
                    let tied = LIGATURES.iter().fold(t.clone(), |t, (from, to)| t.replace(from, &to.to_string()));
                    if tied != t && self.own(st, &tied).is_some() { EditRun { text: tied, style: st.clone() } } else { EditRun { text: t, style: RunStyle { family: Some(self.family_of(st)), ..st.clone() } } }
                };
                match out.last_mut() { Some(l) if l.style == made.style => l.text += &made.text, _ => out.push(made) }
            }
        }
        out
    }
    /// Belgenin kendi yazı tipi bu harfi yazabiliyor mu? Gömülü tipte çoğu zaman yalnızca belgede geçen harfler bulunur.
    fn font_for(&self, i: usize, c: char) -> Option<H> {
        let p = &self.list[i];
        let all = || std::iter::once(p.font).chain(self.twins[&p.name].iter().copied());
        all().find(|&f| self.knows(f, c)).or_else(|| all().find(|&f| self.coded(f, c).is_some())).or_else(|| all().find(|&f| self.prove(f, c)))
    }
    fn source(&self, st: &RunStyle) -> Option<usize> { usize::try_from(st.source).ok().filter(|i| *i < self.list.len()) }
    fn own(&self, st: &RunStyle, text: &str) -> Option<usize> {
        let i = self.source(st)?;
        let p = &self.list[i];
        // Hangi harf olduğu bilinmeyen işaret, yazı tipi değiştirilse de belgedeki çizimiyle kalır.
        let m = self.mark(p.font);
        if text.chars().all(|c| m.as_ref().is_some_and(|m| drawn_code(c).is_some_and(|k| m.widths.contains_key(&k)))) { return Some(i) }
        if st.family.as_ref().is_some_and(|f| !f.is_empty()) || st.bold != p.bold || st.italic != p.italic { return None }
        text.chars().all(|c| c == ' ' || self.font_for(i, c).is_some()).then_some(i)
    }
    /// Harf yazı tipinde gerçekten var mı: çizimi boş olmamalı ve geri okununca aynı harf çıkmalı.
    fn prove(&self, font: H, c: char) -> bool {
        if let Some(v) = self.tried.borrow().get(&(font, c)) { return *v }
        let (d, m, code) = (self.d, self.d.m, c as u32);
        // Adı yazılmamış harfin yerinde görünen işaret, o yazı tipinde aslında yoktur.
        let ok = code <= 0xffff && self.dot(font).is_none_or(|x| x.code != code) && self.mark(font).is_none_or(|x| !x.unnamed.contains(&code)) && d.advance(font, code, 10.0) > 0.0 && !self.empty(font, code) && unsafe {
            d.text_object(font, 10.0, &c.to_string()).is_some_and(|o| {
                (m.FPDFPageObj_Transform)(o, 1.0, 0.0, 0.0, 1.0, 20.0, 20.0);
                (m.FPDFPage_InsertObject)(self.page, o);
                let tp = (m.FPDFText_LoadPage)(self.page);
                let back = d.read16(|b, n| (m.FPDFTextObj_GetText)(o, tp, b, n));
                (m.FPDFText_ClosePage)(tp);
                d.discard(self.page, o);
                use unicode_normalization::UnicodeNormalization;
                trim(&back) == c.to_string() || LIGATURES.iter().any(|l| l.1 == c) && trim(&back).nfkc().eq(c.nfkc())
            })
        };
        self.tried.borrow_mut().insert((font, c), ok);
        ok
    }
    /// Harfin çizimi boş mu?
    fn empty(&self, font: H, code: u32) -> bool { let m = self.d.m; unsafe { let g = (m.FPDFFont_GetGlyphPath)(font, code, 10.0); g.is_null() || (m.FPDFGlyphPath_CountGlyphSegments)(g) <= 0 } }
    /// Boşluk yazı tipinde gerçekten yol alıyor mu? PDFium araya kendi koyduğu boşluğu da metinde verir; o tipte boşluk olmayabilir.
    fn leaps(&self, font: H, gap: f64) -> bool {
        let (d, m) = (self.d, self.d.m);
        let Some(c) = self.known.get(&font).and_then(|k| k.iter().copied().filter(|&c| c.is_ascii_alphanumeric() && d.advance(font, c as u32, 1000.0) > 0.0).min()) else { return true };
        let Some(o) = d.text_object(font, 100.0, &format!("{c} {c}")) else { return true };
        let at: Vec<f64> = unsafe {
            (m.FPDFPage_InsertObject)(self.page, o);
            let tp = (m.FPDFText_LoadPage)(self.page);
            let at = (0..(m.FPDFText_CountChars)(tp)).filter(|&i| (m.FPDFText_GetTextObject)(tp, i) == o && (m.FPDFText_GetUnicode)(tp, i) == c as u32).map(|i| { let (mut x, mut y) = (0.0, 0.0); (m.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y); x }).collect();
            (m.FPDFText_ClosePage)(tp);
            at
        };
        d.discard(self.page, o);
        let [a, b] = at[..] else { return true };
        ((b - a) / 100.0 - d.advance(font, c as u32, 1000.0) / 1000.0 - gap).abs() < 0.05
    }
    fn owns(&self, r: &EditRun) -> bool { split_marks(&r.text).iter().all(|t| self.own(&r.style, t).is_some()) }
    fn family_of(&self, st: &RunStyle) -> String {
        if let Some(f) = &st.family { return f.clone() }
        match self.source(st) { Some(i) => self.list[i].near.clone(), None => families()[0].clone() }
    }
    fn key(&self, st: &RunStyle) -> String { format!("{} {} {}", self.family_of(st), st.bold, st.italic) }
    /// Yazılacak bütün harfler önce bildirilir ki yazı tipi bir kez ve küçük gömülsün.
    fn want(&self, st: &RunStyle, text: &str) -> R<()> {
        if self.own(st, text).is_some() { return Ok(()) }
        let key = self.key(st);
        let f = self.faces.borrow_mut().entry(key.clone()).or_insert_with(|| face(&self.family_of(st), st.bold, st.italic)).clone();
        let mut missing: Vec<char> = vec![];
        for c in text.chars() { if !f.has(c) && !missing.contains(&c) { missing.push(c) } }
        if missing.iter().any(|&c| matches!(get_general_category(c), Gc::Control | Gc::Format | Gc::Surrogate | Gc::PrivateUse | Gc::Unassigned)) { return fail("Bu yazı barkod gibi özel bir yazı tipiyle yapılmış; başka harflerle değiştirilemez.") }
        if !missing.is_empty() { return fail(format!("Bu yazı tipinde şu karakterler yok: {}. Başka bir yazı tipi seç.", missing.iter().take(8).map(char::to_string).collect::<Vec<_>>().join(" "))) }
        self.wanted.borrow_mut().entry(key).or_insert_with(|| [32].into()).extend(text.chars().map(|c| c as u32));
        Ok(())
    }
    fn get(&self, st: &RunStyle, text: &str) -> R<Rc<Pen>> {
        let own = self.own(st, text);
        let key = match own { Some(i) => format!("belge {:?}", self.list[i].font), None => self.key(st) };
        if let Some(p) = self.made.borrow().get(&key) { return Ok(p.clone()) }
        let face = if own.is_none() { self.faces.borrow().get(&key).cloned() } else { None };
        let mut fresh = std::ptr::null_mut();
        if let Some(f) = &face && let Some(w) = self.wanted.borrow().get(&key) && let Some(data) = subset(&f.bytes, &w.iter().copied().collect::<Vec<_>>(), None) { fresh = self.d.load_font(&data) }
        if own.is_none() && fresh.is_null() { return fail("Yazı tipi belgeye eklenemedi.") }
        // Boşluğu olmayan yazı tipi, yerine içi boş bir kutu çizer; öyleyse boşluk yazılmaz, sözcükler ayrı ayrı konur.
        let space = own.is_none_or(|i| { let f = self.list[i].font; let gap = self.d.advance(f, 32, 1000.0) / 1000.0; self.knows(f, ' ') && gap > 0.12 && gap < 0.7 && self.empty(f, 32) && self.leaps(f, gap) });
        // Belgedeki eğik yazı, düz tipin yatırılmasıyla yapılmış olabilir.
        let slant = match own { Some(i) => { let m = self.list[i].m; (m[2] / if m[3] != 0.0 { m[3] } else { 1.0 }).abs() > 0.12 } None => face.is_some_and(|f| f.slant) };
        let pen = Rc::new(Pen { piece: own, fresh, widths: RefCell::default(), space, slant });
        self.made.borrow_mut().insert(key, pen.clone());
        Ok(pen)
    }
    fn base(&self, pen: &Pen) -> H { pen.piece.map_or(pen.fresh, |i| self.list[i].font) }
    fn font(&self, pen: &Pen, c: char) -> H { pen.piece.map_or(pen.fresh, |i| self.font_for(i, c).unwrap_or(std::ptr::null_mut())) }
    fn width(&self, pen: &Pen, t: &str) -> f64 {
        t.chars().map(|c| {
            if let Some(w) = pen.widths.borrow().get(&c) { return *w }
            let v = if c == ' ' { if pen.space { self.d.advance(self.base(pen), 32, 1000.0) / 1000.0 } else { GAP } } else {
                let f = self.font(pen, c);
                match if pen.piece.is_some() { self.coded(f, c).filter(|x| x.1 != 0.0) } else { None } { Some(x) => x.1, None if f.is_null() => 0.0, None => self.d.advance(f, c as u32, 1000.0) / 1000.0 }
            };
            pen.widths.borrow_mut().insert(c, v);
            v
        }).sum()
    }
    /// Yazıyı, aynı yazı tipi nesnesiyle yazılan parçalara böler.
    fn parts(&self, pen: &Pen, t: &str) -> Vec<Ink> {
        let mut out: Vec<Ink> = vec![];
        for c in t.chars() {
            // Boşluk, kutunun kendi tipindendir: yanındaki harfin tipinde boşluk olmayabilir, yerine kutu çizilir.
            let font = if c == ' ' { self.base(pen) } else { self.font(pen, c) };
            let code = if pen.piece.is_some() { self.coded(font, c).map(|x| x.0) } else { None };
            match out.last_mut() { Some(l) if l.font == font && l.code.is_none() && code.is_none() => l.text.push(c), _ => out.push(Ink { font, text: c.into(), code }) }
        }
        out
    }
    fn run_width(&self, st: &RunStyle, text: &str) -> R<f64> { let p = self.get(st, text)?; Ok((self.width(&p, text) * st.size + st.track * text.chars().count() as f64) * st.stretch) }
    fn wide(&self, runs: &[EditRun]) -> R<f64> { runs.iter().map(|r| self.run_width(&r.style, &r.text)).sum() }
    /// Parçayı taşıyan yeni yazı nesnesi.
    fn ink(&self, i: &Ink, size: f64, message: &str) -> R<H> {
        let m = self.d.m;
        if i.font.is_null() { return fail(message) }
        match i.code {
            None => self.d.text_object(i.font, size, &i.text).map_or_else(|| fail(message), Ok),
            Some(c) => unsafe { let o = (m.FPDFPageObj_CreateTextObj)(self.d.doc, i.font, size as f32); if o.is_null() || (m.FPDFText_SetCharcodes)(o, &c, 1) == 0 { return fail(message) } Ok(o) }
        }
    }
}
const LIGATURES: [(&str, char); 5] = [("ffi", 'ﬃ'), ("ffl", 'ﬄ'), ("ff", 'ﬀ'), ("fi", 'ﬁ'), ("fl", 'ﬂ')];
/// Simge yazı tipinin özel işaretlerini yanlarındaki harflerden ayırır.
fn split_marks(t: &str) -> Vec<String> {
    let is = |c: char| ('\u{e000}'..='\u{f8ff}').contains(&c);
    let mut out: Vec<String> = vec![];
    for c in t.chars() { match out.last_mut() { Some(l) if l.ends_with(is) == is(c) => l.push(c), _ => out.push(c.into()) } }
    out
}
/// Yazıyı, her boşluk ayrı parça olacak biçimde böler.
fn split_spaces(t: &str) -> Vec<String> { let mut out: Vec<String> = vec![]; for c in t.chars() { match out.last_mut() { Some(l) if c != ' ' && l != " " => l.push(c), _ => out.push(c.into()) } } out }
/// `gap`: sözcükten sonra boşluk var.
#[derive(Clone, Default)]
struct Word { runs: Vec<EditRun>, gap: bool }
fn words(runs: &[EditRun]) -> Vec<Word> {
    let mut list = vec![Word::default()];
    for r in runs { for text in split_spaces(&r.text) {
        let space = text == " ";
        if !space && list.last().unwrap().gap { list.push(Word::default()) }
        let w = list.last_mut().unwrap();
        w.gap |= space;
        w.runs.push(EditRun { text, style: r.style.clone() });
    } }
    list.retain(|w| !w.runs.is_empty());
    list
}
fn join(list: &[Word]) -> Vec<EditRun> { let mut out: Vec<EditRun> = vec![]; for r in list.iter().flat_map(|w| &w.runs) { match out.last_mut() { Some(l) if l.style == r.style => l.text += &r.text, _ => out.push(r.clone()) } } out }
fn trimmed(mut runs: Vec<EditRun>) -> Vec<EditRun> { while let Some(l) = runs.last_mut() { l.text = trim_end(&l.text).into(); if !l.text.is_empty() { break } runs.pop(); } runs }
/// Sözcük satır sonunda tireyle bölünmüşse parçalar birleşir.
fn glue(mut a: Vec<Word>, b: &[Word]) -> Vec<Word> {
    let Some(x) = a.last_mut() else { return b.to_vec() };
    let end = x.runs.last_mut().unwrap();
    let broken = { let mut c = end.text.chars().rev(); c.next() == Some('-') && c.next().is_some_and(is_lower) };
    if let Some(y) = b.first() && broken && y.runs[0].text.starts_with(is_lower) {
        end.text.pop();
        x.runs.extend(y.runs.iter().cloned());
        x.gap = y.gap;
        a.extend_from_slice(&b[1..]);
        return a
    }
    if !x.gap { let style = end.style.clone(); x.runs.push(EditRun { text: " ".into(), style }); x.gap = true }
    a.extend_from_slice(b);
    a
}
/// `at`, `rest`: satırın ve sığmayıp altına geçenlerin kutunun soluna uzaklığı.
#[derive(Clone)]
struct Laid { from: Option<usize>, same: bool, runs: Vec<EditRun>, soft: bool, at: f64, rest: f64 }
/// Uzayan satırdan taşan sözcükler sonraki satıra geçer, kısalan satıra sonrakinden sözcük gelir. Değişmeyen satırlarda durur.
fn flow(pens: &Pens, lines: &[OutLine], view: Option<&EditBlock>, whole: f64, all: bool) -> R<Vec<Laid>> {
    let place = |from: Option<usize>| -> (f64, f64) {
        let (Some(i), Some(v)) = (from, view) else { return (0.0, 0.0) };
        if !matches!(v.align, Align::Left | Align::Justify) { return (0.0, 0.0) }
        let l = &v.lines[i];
        let at = if all { 0.0 } else { l.rect.x - v.rect.x };
        (at, match v.lines.get(i + 1) { Some(n) if !all && l.soft => n.rect.x - v.rect.x, _ => at + l.hang.unwrap_or(0.0) })
    };
    let mut todo: VecDeque<Laid> = lines.iter().enumerate().map(|(i, l)| {
        let (at, rest) = place(l.from);
        let soft = l.soft.unwrap_or_else(|| l.from.is_some_and(|f| view.is_some_and(|v| v.lines[f].soft) && lines.get(i + 1).is_some_and(|n| n.from == Some(f + 1))));
        Laid { from: l.from, same: l.same && !all, runs: l.runs.clone(), soft, at, rest }
    }).collect();
    let mut out = vec![];
    while let Some(mut l) = todo.pop_front() {
        if l.same { out.push(l); continue }
        // İçeriden başlayan satıra daha az yazı sığar.
        let limit = whole - l.at;
        let mut list = words(&l.runs);
        let size = |w: &[Word]| pens.wide(&trimmed(join(w)));
        let mut over: Vec<Word> = vec![];
        while list.len() > 1 && size(&list)? > limit * 1.004 { over.insert(0, list.pop().unwrap()) }
        if !over.is_empty() {
            match todo.front_mut().filter(|_| l.soft) {
                Some(next) => { next.runs = join(&glue(over, &words(&next.runs))); next.same = false }
                None => todo.push_front(Laid { from: None, same: false, runs: join(&over), soft: false, at: l.rest, rest: l.rest })
            }
            l.soft = true;
        } else {
            while l.soft && let Some(front) = todo.front_mut() {
                let next = words(&front.runs);
                if next.is_empty() { break }
                let more = glue(list.clone(), &next[..1]);
                if size(&more)? > limit * 0.985 { break }
                list = more;
                front.runs = join(&next[1..]);
                front.same = false;
                if next.len() == 1 { l.soft = front.soft; todo.pop_front(); }
            }
        }
        l.runs = trimmed(join(&list));
        out.push(l);
    }
    Ok(out)
}
struct Spot { top: usize, alpha: u32 }
/// Bir satırı `x` noktasından başlayarak yazar. `spread`: iki yana yaslı satırda sözcük başına eklenen boşluk.
#[allow(clippy::too_many_arguments)]
fn write(d: &Belge, page: H, pens: &Pens, to_user: M6, runs: &[EditRun], x: f64, base: f64, spot: &mut Spot, spread: f64) -> R<()> {
    let mut at = x;
    for r in runs {
        let pen = pens.get(&r.style, &r.text)?;
        let st = &r.style;
        let from = pens.source(st).map(|i| &pens.list[i]);
        // Harf arası açıksa harf harf, boşluğu olmayan yazı tipinde ve yaslı satırda sözcük sözcük yazılır.
        let parts = if st.track != 0.0 { r.text.chars().map(String::from).collect() } else if !pen.space || spread != 0.0 { split_spaces(&r.text) } else { vec![r.text.clone()] };
        for i in parts.iter().flat_map(|t| pens.parts(&pen, t)) {
            if !i.text.chars().all(blank) {
                let [r, g, b] = st.color;
                let main = (0.0, 0.0, [r, g, b, spot.alpha]);
                // Kopyanın rengi yazınınkiyle aynıysa yeni renge o da geçer.
                let echo = from.into_iter().flat_map(|s| s.echo.iter().map(|e| (e.dx, e.dy, if e.color[..3] == s.color { [r, g, b, e.color[3]] } else { e.color })));
                for (dx, dy, [r, g, b, a]) in std::iter::once(main).chain(echo) {
                    let o = pens.ink(&i, st.size, "Yazı eklenemedi.")?;
                    d.set_matrix(o, mul(to_user, [st.stretch, 0.0, if pen.slant { 0.21 } else { 0.0 }, -1.0, at + dx, base - st.rise.unwrap_or(0.0) + dy]));
                    unsafe { (d.m.FPDFPageObj_SetFillColor)(o, r, g, b, a) };
                    if let Some(s) = from { s.outline.recolor(s.color, st.color).lay(d, o) }
                    d.insert_at(page, o, spot.top);
                    spot.top += 1;
                }
            }
            at += pens.run_width(st, &i.text)? + if i.text == " " { spread } else { 0.0 };
        }
    }
    Ok(())
}
pub fn remove(d: &Belge, page: H, l: Leaf) -> R<()> {
    if !l.form.is_null() { d.grouped.borrow_mut().push((l.form, None)) }
    unsafe {
        if (if l.form.is_null() { (d.m.FPDFPage_RemoveObject)(page, l.obj) } else { (d.m.FPDFFormObj_RemoveObject)(l.form, l.obj) }) == 0 { return fail("Öge silinemedi.") }
        (d.m.FPDFPageObj_Destroy)(l.obj);
    }
    Ok(())
}
/// Birkaç hücreye yayılan nesneleri, harfleri yerinden oynatmadan hücre başına ayrı nesnelere böler.
fn detach(d: &Belge, page: H, s: &mut Sheet, only: impl Fn(usize) -> bool) -> R<()> {
    let m = d.m;
    let mut wholes: Vec<usize> = vec![];
    for &i in s.blocks.iter().flat_map(|b| &b.lines).flat_map(|l| &l.pieces) { if let Some(p) = &s.pieces[i].part && only(i) && !wholes.contains(&p.whole) { wholes.push(p.whole) } }
    if wholes.is_empty() { return Ok(()) }
    let pens = Pens::new(d, page, s);
    for w in wholes {
        let echoes = std::mem::take(&mut s.pieces[w].echo);
        for e in &echoes {
            remove(d, page, e.leaf)?;
            if e.leaf.form.is_null() { s.shift(e.leaf.top, -1) }
        }
        let whole = s.pieces[w].leaf;
        let at = (whole.top + !whole.form.is_null() as usize).min(unsafe { (m.FPDFPage_CountObjects)(page) } as usize);
        let mut top = at;
        let outline = Outline::of(d, whole.obj);
        let mut fresh: Vec<(usize, Vec<(Leaf, Vec<Echo>)>)> = vec![];
        for i in 0..s.pieces.len() {
            let p = &s.pieces[i];
            let Some(part) = p.part.as_ref().filter(|x| x.whole == w) else { continue };
            let mut objs: Vec<(Leaf, Vec<Echo>)> = vec![];
            let pen = pens.get(&p.style, &p.text.replace(' ', ""))?;
            let mut run: Option<(Ink, Glyph, f64)> = None;
            let mut flush = |r: Option<(Ink, Glyph, f64)>| -> R<()> {
                let Some((ink, from, _)) = r else { return Ok(()) };
                let mut lay = |dx: f64, dy: f64, fill: Option<[u32; 4]>| -> R<Leaf> {
                    let o = pens.ink(&ink, p.pt, "Yazı ayrılamadı.")?;
                    d.set_matrix(o, mul(s.to_user, [p.m[0], p.m[1], p.m[2], p.m[3], from.x + dx, from.y + dy]));
                    if let Some([r, g, b, a]) = fill { unsafe { (m.FPDFPageObj_SetFillColor)(o, r, g, b, a) }; }
                    outline.lay(d, o);
                    d.insert_at(page, o, top);
                    top += 1;
                    Ok(Leaf { obj: o, form: std::ptr::null_mut(), out: inv(s.to_user), chain: ONE, top: top - 1 })
                };
                let main = lay(0.0, 0.0, colour(m.FPDFPageObj_GetFillColor, whole.obj))?;
                objs.push((main, echoes.iter().map(|e| Ok(Echo { leaf: lay(e.dx, e.dy, Some(e.color))?, ..*e })).collect::<R<_>>()?));
                Ok(())
            };
            for g in &part.glyphs {
                let t = g.c.to_string();
                let Some(i) = pens.parts(&pen, &t).into_iter().next() else { continue };
                // Harf, bir öncekinin bittiği yerde değilse ayrı nesneyle kendi yerine konur.
                if run.as_ref().is_some_and(|(r, _, end)| r.font != i.font || r.code.is_some() || i.code.is_some() || (g.x - end).abs() > 0.004 * p.size) { flush(run.take())? }
                let r = run.get_or_insert((Ink { font: i.font, text: String::new(), code: i.code }, *g, g.x));
                r.0.text.push(g.c);
                r.2 += pens.width(&pen, &t) * p.pt * p.m[0].hypot(p.m[1]);
            }
            flush(run)?;
            fresh.push((i, objs));
        }
        let by = (top - at) as i64 - whole.form.is_null() as i64;
        s.shift(at, by);
        remove(d, page, whole)?;
        for (i, objs) in fresh {
            let Some((first, echo)) = objs.first().cloned() else { continue };
            (s.pieces[i].leaf, s.pieces[i].echo, s.pieces[i].part) = (first, echo, None);
            let more: Vec<usize> = objs[1..].iter().map(|(o, echo)| { let mut p = s.pieces[i].clone(); (p.leaf, p.echo) = (*o, echo.clone()); p.text.clear(); s.pieces.push(p); s.pieces.len() - 1 }).collect();
            if let Some((l, k)) = s.blocks.iter_mut().flat_map(|b| &mut b.lines).find_map(|l| l.pieces.iter().position(|&q| q == i).map(|k| (l, k))) { l.pieces.splice(k + 1..k + 1, more); }
        }
    }
    Ok(())
}
/// Ekran ölçüsündeki bir dönüşümü, nesnenin kendi yerinde uygular.
pub fn shift(d: &Belge, l: Leaf, t: M6) {
    if !l.form.is_null() { d.grouped.borrow_mut().push((l.form, Some((l.obj, l.chain, l.top)))) }
    let [a, b, c, e, f, g] = mul(inv(l.out), mul(t, l.out)); unsafe { (d.m.FPDFPageObj_Transform)(l.obj, a, b, c, e, f, g); (d.m.FPDFPageObj_TransformClipPath)(l.obj, a, b, c, e, f, g); } }

/// Uzayan kutunun altındaki yazı, resim ve çizgileri aşağı kaydırır.
#[allow(clippy::too_many_arguments)]
fn make_way(d: &Belge, page: H, s: &mut Sheet, block: usize, from: f64, to: f64, base: f64, by: f64, force: bool) -> R<bool> {
    // Kayan hücre, aynı nesnedeki yan hücreyi sürüklemesin.
    detach(d, page, s, |_| true)?;
    let mut things: Vec<Thing> = vec![];
    let mut leaves: Vec<Vec<Leaf>> = vec![];
    for (i, o) in s.blocks.iter().enumerate() { if i != block && o.view.kind == BlockKind::Text { things.push(Thing { rect: o.view.rect, path: false }); leaves.push(s.leaves(o)) } }
    for x in &s.all { if let Some(rect) = x.rect { things.push(Thing { rect, path: x.kind == PATH }); leaves.push(vec![x.leaf]) } }
    let v = &s.blocks[block].view;
    let p = push_down(&things, s.w, s.h, v.rect, from, to, base, by, v.pitch);
    if p.over && !force { return fail(NO_ROOM) }
    for &(i, down) in &p.moves { for l in &leaves[i] { shift(d, *l, [1.0, 0.0, 0.0, 1.0, 0.0, down]) } }
    for &(i, by) in &p.grows {
        let (r, l) = (things[i].rect, leaves[i][0]);
        // Bütün tabloyu tek çizimde taşıyan çerçeve uzatılınca satırları kayar; ona dokunulmaz.
        if unsafe { (d.m.FPDFPath_CountSegments)(l.obj) } > 12 { continue }
        let k = (r.h + by) / r.h;
        shift(d, l, [1.0, 0.0, 0.0, k, 0.0, r.y * (1.0 - k)]);
    }
    Ok(!p.moves.is_empty() || !p.grows.is_empty())
}
struct NewText<'a> { lines: &'a [OutLine], align: Align, spread: f64, x: Option<f64>, width: Option<f64> }
fn set_text(d: &Belge, page: H, s: &mut Sheet, block: usize, c: NewText, force: bool) -> R<Rect> {
    let b = &s.blocks[block];
    let v = &b.view;
    if b.lines.is_empty() { return fail("Eğik yazı yerinde değiştirilemez; silip yeniden yazabilirsin.") }
    if c.lines.iter().any(|l| l.from.is_some_and(|f| f >= v.lines.len())) { return fail("Sayfa bu arada değişti. Kutuyu yeniden seç.") }
    let pens = Pens::new(d, page, s);
    // Simge yazı tipinin işaretleri, yanlarına yazılan harflerden ayrılır; başka yazı tipinde karşılıkları yoktur.
    let lines: Vec<OutLine> = c.lines.iter().map(|l| if l.same { l.clone() } else { OutLine { runs: pens.soften(l.runs.iter().flat_map(|r| split_marks(&r.text).into_iter().map(|text| EditRun { text, style: r.style.clone() })).collect()), ..l.clone() } }).collect();
    for l in &lines { for r in &l.runs { if !l.same || c.width.is_some() || v.lines.len() > 1 { pens.want(&r.style, &r.text)? } } }
    let single = v.lines.len() == 1 && c.width.is_none();
    let x0 = c.x.unwrap_or(v.rect.x);
    let width = c.width.unwrap_or(v.rect.w);
    // Kendi yazı tipiyle yeniden yazılan satır, aralık farkı yüzünden kıl payı taşıp bölünmesin.
    let mut own = 0.0f64;
    if c.width.is_none() && !single { for l in lines.iter().filter(|l| !l.same).filter_map(|l| v.lines.get(l.from?)) { if l.runs.iter().all(|r| pens.owns(r)) { own = own.max(pens.wide(&l.runs)? * 1.002) } } }
    // Tek satırlık kutu yazıldıkça sayfa kenarına kadar uzar.
    let limit = own.max(12.0).max(if single && c.align == Align::Left { v.room.unwrap_or(s.w - x0 - 8.0) } else if single { s.w } else { width.max(1.0) });
    let laid = flow(&pens, &lines, Some(v), limit, c.width.is_some())?;
    let realign = c.align != v.align || c.x.is_some() || c.width.is_some();
    let first = &s.pieces[b.lines[0].pieces[0]];
    let mut spot = Spot { top: (first.leaf.top + !first.leaf.form.is_null() as usize).min(unsafe { (d.m.FPDFPage_CountObjects)(page) } as usize), alpha: first.alpha };
    let mut y = v.lines[0].base;
    let mut kept: HashSet<usize> = HashSet::new();
    let mut jobs: Vec<(usize, f64, f64, f64)> = vec![];
    for (i, l) in laid.iter().enumerate() {
        if i > 0 {
            let gap = match l.from { Some(f) if f > 0 => v.lines[f].base - v.lines[f - 1].base, _ => v.pitch };
            let grown = l.runs.iter().map(|r| r.style.size / pens.source(&r.style).map(|i| pens.list[i].size).filter(|z| *z != 0.0).unwrap_or(r.style.size)).fold(1.0, f64::max);
            y += gap * c.spread * if l.same { 1.0 } else { grown };
        }
        // Paragrafa eklenen satır, paragrafın öteki satırlarıyla aynı hizadan başlar.
        let side = x0 + if c.align == v.align { l.at } else { 0.0 };
        let old = l.from.filter(|_| l.same).map(|f| &b.lines[f]);
        let w = match old { Some(o) => o.end - o.x, None => pens.wide(&l.runs)? };
        let just = (c.align == Align::Justify || c.align == v.align && b.tight) && l.soft && i + 1 < laid.len();
        let x = if just { side } else { match c.align { Align::Center => x0 + (width - w) / 2.0, Align::Right => x0 + width - w, _ => side } };
        if let Some(o) = old && !(just && realign) {
            let (dx, dy) = (if realign { x - o.x } else { 0.0 }, y - o.base);
            if dx.abs() > 0.01 || dy.abs() > 0.01 { for l in o.pieces.iter().flat_map(|&p| s.pieces[p].leaves()) { shift(d, l, [1.0, 0.0, 0.0, 1.0, dx, dy]) } }
            kept.extend(&o.pieces);
            continue
        }
        let gaps = l.runs.iter().flat_map(|r| r.text.chars()).filter(|c| *c == ' ').count();
        jobs.push((i, x, y, if just && gaps > 0 { ((width - (side - x0) - w) / gaps as f64).max(0.0) } else { 0.0 }));
    }
    let mut ends = vec![];
    for &(i, x, y, spread) in &jobs { write(d, page, &pens, s.to_user, &laid[i].runs, x, y, &mut spot, spread)?; ends.push(x + pens.wide(&laid[i].runs)?) }
    for &p in b.lines.iter().flat_map(|l| &l.pieces) { if !kept.contains(&p) { for l in s.pieces[p].leaves() { remove(d, page, l)? } } }
    let r = v.rect;
    let (from, far) = (low(jobs.iter().map(|j| j.1)).min(r.x).min(x0), high(ends.into_iter()).max(r.x + r.w));
    let base = v.lines[v.lines.len() - 1].base;
    let size = v.lines[0].runs[0].style.size;
    if y - base > 1.0 && make_way(d, page, s, block, from, far, base, y - base, force)? { return Ok(Rect { x: 0.0, y: r.y - 4.0, w: s.w, h: s.h }) }
    Ok(Rect { x: from, y: r.y - 4.0, w: far.max(x0 + width) - from, h: r.h.max(y - r.y + size) + 8.0 })
}

pub enum Job<'a> { Change { block: usize, guard: &'a str, change: &'a BlockChange }, Add { x: f64, y: f64, width: f64, lines: &'a [Vec<EditRun>], align: Align } }
pub fn block_edit(d: &Belge, index: usize, force: bool, job: Job) -> R<()> {
    let m = d.m;
    let look = || d.render(index, 1.0, View::default());
    let before = if force { None } else { Some(look()?) };
    let touched = d.with_text(index, |page, tp| {
        let mut s = sheet(d, page, tp);
        s.joined = joined(d, tp);
        let mut touched: Vec<Rect> = vec![];
        match job {
            Job::Add { x, y: y0, width, lines, align } => {
                let pens = Pens::new(d, page, &s);
                let lines: Vec<OutLine> = lines.iter().map(|r| OutLine { from: None, same: false, soft: None, runs: r.iter().map(|r| EditRun { text: r.text.clone(), style: RunStyle { source: -1, ..r.style.clone() } }).collect() }).collect();
                for r in lines.iter().flat_map(|l| &l.runs) { pens.want(&r.style, &r.text)? }
                let usual = lines.first().and_then(|l| l.runs.first()).map(|r| r.style.size).filter(|z| *z != 0.0).unwrap_or(11.0);
                let mut spot = Spot { top: d.objects(page).len(), alpha: 255 };
                let mut y = y0;
                for l in flow(&pens, &lines, None, width.max(12.0), false)? {
                    let size = Some(l.runs.iter().map(|r| r.style.size).fold(0.0, f64::max)).filter(|z| *z != 0.0).unwrap_or(usual);
                    y += if y == y0 { 0.95 } else { 1.2 } * size;
                    let w = pens.wide(&l.runs)?;
                    write(d, page, &pens, s.to_user, &l.runs, match align { Align::Center => x + (width - w) / 2.0, Align::Right => x + width - w, _ => x }, y, &mut spot, 0.0)?;
                }
                touched.push(Rect { x: 0.0, y: 0.0, w: s.w, h: s.h });
            }
            Job::Change { block, guard, change } => {
                if s.blocks.get(block).is_none_or(|b| b.view.guard != guard) { return fail("Sayfa bu arada değişti. Kutuyu yeniden seç.") }
                let mine: HashSet<usize> = s.blocks[block].lines.iter().flat_map(|l| l.pieces.iter().copied()).collect();
                detach(d, page, &mut s, |p| mine.contains(&p))?;
                let own = s.leaves(&s.blocks[block]);
                let r = s.blocks[block].view.rect;
                let (cx, cy) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
                let mut apply = |t: M6| { for l in &own { shift(d, *l, t) } touched.push(crate::sekil::around(&[[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(|[x, y]| put(t, x, y)), 0.0)) };
                match change {
                    BlockChange::Text { lines, align, spread, x, width } => { let t = set_text(d, page, &mut s, block, NewText { lines, align: *align, spread: *spread, x: *x, width: *width }, force)?; touched.push(t) }
                    BlockChange::Move { dx, dy } => apply([1.0, 0.0, 0.0, 1.0, *dx, *dy]),
                    BlockChange::Fit { rect: q } => { let (kx, ky) = (q.w / r.w, q.h / r.h); if !(kx > 0.01 && ky > 0.01) { return fail("Boyut çok küçük.") } apply([kx, 0.0, 0.0, ky, q.x - r.x * kx, q.y - r.y * ky]) }
                    BlockChange::Turn { by } => { let k = by.signum(); apply([0.0, k, -k, 0.0, cx + k * cy, cy - k * cx]) }
                    BlockChange::Flip { axis } => apply(if *axis == Axis::X { [-1.0, 0.0, 0.0, 1.0, 2.0 * cx, 0.0] } else { [1.0, 0.0, 0.0, -1.0, 0.0, 2.0 * cy] }),
                    BlockChange::Delete => for l in &own { remove(d, page, *l)? },
                    BlockChange::Order { to } => {
                        if own.iter().any(|l| !l.form.is_null()) { return fail("Bu öge bir grubun içinde; sırası değiştirilemez.") }
                        let n = d.objects(page).len();
                        for (i, l) in own.iter().enumerate() { unsafe { (m.FPDFPage_RemoveObject)(page, l.obj) }; d.insert_at(page, l.obj, if *to == Side::Front { n - 1 } else { i }); }
                    }
                }
                touched.push(r);
            }
        }
        d.commit(page)?;
        Ok(touched)
    })?;
    if let Some(a) = before { guard_page(&a, &look()?, &touched)? }
    Ok(())
}
/// PDFium sayfayı yeniden yazarken bazı gölge ve maskeleri koruyamaz. Dokunulmayan yerler değiştiyse kullanıcıya sorulur.
pub fn guard_page(a: &Bitmap, b: &Bitmap, touched: &[Rect]) -> R<()> {
    let w = a.width as usize;
    let off = a.data.chunks_exact(4).zip(b.data.chunks_exact(4)).enumerate().filter(|(i, (p, q))| {
        if (0..3).map(|c| p[c].abs_diff(q[c]) as u32).sum::<u32>() < 40 { return false }
        let (x, y) = ((i % w) as f64, (i / w) as f64);
        !touched.iter().any(|r| x >= r.x - 4.0 && x <= r.x + r.w + 4.0 && y >= r.y - 4.0 && y <= r.y + r.h + 4.0)
    }).count();
    if off as f64 > (a.width * a.height) as f64 * 0.0004 { fail(SIDE_EFFECT) } else { Ok(()) }
}
/// Sayfanın yazıları silinmiş görüntüsü (JPEG).
pub fn lift_picture(d: &Belge, page: usize, dpi: f64, inks: impl Iterator<Item = Rect>) -> R<Vec<u8>> { d.picture(page, dpi, true, |p, k| for r in inks { erase(p, k, Yer { x: r.x, y: r.y, w: r.w, h: r.h }) }) }
pub fn lift(d: &Belge, index: usize, dpi: f64, words: &[LiftWord], ready: Option<&[u8]>, rules: &[LiftRule]) -> R<()> {
    let m = d.m;
    let jpg = match ready { Some(p) => p.to_vec(), None => lift_picture(d, index, dpi, words.iter().map(|w| w.ink))? };
    d.with_page(index, |page| {
        d.lay_picture(page, &jpg, true)?;
        let tp = unsafe { (m.FPDFText_LoadPage)(page) };
        if tp.is_null() { return fail("Sayfanın metni okunamadı.") }
        let s = sheet(d, page, tp);
        unsafe { (m.FPDFText_ClosePage)(tp) };
        let pens = Pens::new(d, page, &s);
        // Yazı tipinde olmayan harfler atlanır; sözcüğün kalanı yazılır.
        let list: Vec<(EditRun, &LiftWord)> = words.iter().filter_map(|x| {
            let style = RunStyle { source: -1, family: Some(x.family.clone()), near: x.family.clone(), size: x.size, color: x.color, bold: x.bold, italic: x.italic, stretch: x.stretch, track: 0.0, rise: None, drawn: None };
            let text = if pens.want(&style, &x.text).is_ok() { x.text.clone() } else { x.text.chars().filter(|c| pens.want(&style, &c.to_string()).is_ok()).collect() };
            (!text.is_empty()).then_some((EditRun { text, style }, x))
        }).collect();
        let mut spot = Spot { top: d.objects(page).len(), alpha: 255 };
        for (r, x) in list { write(d, page, &pens, s.to_user, &[r], x.x, x.base, &mut spot, 0.0)? }
        // Tablo çizgileri görüntünün altına da çizilir: görünmez, ama hücreler kaydedilip açılınca da bunlardan ayrılır.
        for r in rules {
            let [x, y, w, h] = if r.down { [r.at - r.thick / 2.0, r.a, r.thick, r.b - r.a] } else { [r.a, r.at - r.thick / 2.0, r.b - r.a, r.thick] };
            let (p, q) = (put(s.to_user, x, y), put(s.to_user, x + w, y + h));
            let o = d.filled(Area { l: p[0].min(q[0]), b: p[1].min(q[1]), r: p[0].max(q[0]), t: p[1].max(q[1]) }, r.color as Color);
            if !o.is_null() { d.insert_at(page, o, 0); }
        }
        d.commit(page)
    })
}
