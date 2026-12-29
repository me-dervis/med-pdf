//! Word için sayfa düzeni: yazı tipi, girinti, satır aralığı, çizgili tablo, içindekiler satırı ve şekiller.
use crate::aile::nearest;
use crate::ara::blank;
use crate::belge::{Belge, Bitmap, R, Rect, View, round};
use crate::duzen::{png, trim};
use crate::icerik::{FORM, IMAGE};
use crate::onar::mended;
use crate::pdfium::H;
use crate::yon;
use crate::resim::{self, Resim};
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::ffi::{c_int, c_ulong};
use std::rc::Rc;
use std::sync::LazyLock;

#[derive(Clone, Debug)]
pub struct Run { pub text: String, pub font: Rc<str>, pub size: f64, pub bold: bool, pub italic: bool, pub color: Rc<str>, pub under: bool, pub rise: i8 }
#[derive(Clone, Debug)]
pub struct Pic { pub r: Rect, pub data: Rc<Vec<u8>>, pub kind: &'static str, /** Satır içinde duran denklem. */ pub sum: bool }
/// Satırın aralıkla ayrılmış parçası: yazı ya da şekil. `lead`: ilk sözcüğün genişliği.
#[derive(Clone, Debug)]
pub struct Seg { pub x: f64, pub right: f64, pub runs: Vec<Run>, pub pic: Option<Pic>, pub lead: f64 }
#[derive(Clone, Debug)]
pub struct Row { pub x: f64, pub right: f64, pub top: f64, pub bottom: f64, pub base: f64, pub size: f64, pub segs: Vec<Seg>, /// Madde işaretinden sonraki yazının yeri.
    hang: Option<f64>, /// Sağdan sola okunur.
    pub rtl: bool }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Side { Left, Center, Right, Both }
#[derive(Clone, Debug)]
pub struct Text { pub rows: Vec<Row>, pub runs: Vec<Run>, pub align: Side, pub left: f64, pub first: f64, pub right: f64, pub pitch: f64, pub before: f64, pub after: f64,
    /// Noktalarla sayfa numarasına giden satır.
    pub leader: Option<Vec<Run>>, /// Aralıklı parçaların başladığı yerler.
    pub tabs: Option<Vec<f64>>, pub segs: Option<Vec<Seg>>, pub level: usize, pub page: usize, pub joined: bool, pub start: bool, pub tie: bool, pub fill: Option<Rc<str>> }
impl Text { pub fn pictured(&self) -> bool { self.segs.as_ref().is_some_and(|s| s.iter().any(|q| q.pic.is_some())) } }
/// `inset`: yazının hücre kenarlarından uzaklığı. `sides`: üst, sağ, alt, sol çizgi.
#[derive(Clone, Debug)]
pub struct Cell { pub row: usize, pub col: usize, pub rows: usize, pub cols: usize, pub text: Vec<Item>, pub inset: Option<[f64; 2]>, pub sides: [bool; 4], pub fill: Option<Rc<str>>, pub valign: &'static str }
/// `loose`: yan yana bölümler; yüksekliği yazı belirler. `open`: çizgisiz tablo.
#[derive(Clone, Debug)]
pub struct Grid { pub x: f64, pub widths: Vec<f64>, pub heights: Vec<f64>, pub cells: Vec<Cell>, pub pad: f64, pub before: f64, pub after: f64, pub color: Option<Rc<str>>, pub loose: bool, pub open: bool }
#[derive(Clone, Debug)]
pub enum Item { Text(Text), Grid(Grid) }
impl Item {
    pub fn text(&self) -> Option<&Text> { if let Item::Text(t) = self { Some(t) } else { None } }
    pub fn text_mut(&mut self) -> Option<&mut Text> { if let Item::Text(t) = self { Some(t) } else { None } }
    fn gaps(&mut self) -> [&mut f64; 2] { match self { Item::Text(t) => [&mut t.before, &mut t.after], Item::Grid(g) => [&mut g.before, &mut g.after] } }
}
/// `back`: yazının arkasında duran sayfa zemini. `merged`: bütün yazısı önceki sayfadaki paragrafa katıldı.
pub struct Sheet { pub width: f64, pub height: f64, pub top: f64, pub left: f64, pub right: f64, pub low: f64, pub items: Vec<Item>, pub head: Vec<Row>, pub foot: Vec<Row>, pub back: Vec<Pic>, pub merged: bool }

#[derive(Clone)]
struct Ch { c: char, x: f64, r: f64, top: f64, bottom: f64, base: f64, size: f64, font: Rc<str>, bold: bool, italic: bool, color: Rc<str>, space: bool, math: bool, order: usize }
#[derive(Clone)]
struct Bar { a: f64, b: f64, at: f64, color: Rc<str> }
/// `behind`: sayfanın arkasına resim olarak konur; yazıya ayrıca zemin verilmez.
#[derive(Clone)]
struct Area { r: Rect, color: Rc<str>, behind: bool }

macro_rules! re { ($n:ident, $s:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); } }
/// PostScript adından ("ABCDEF+TimesNewRomanPS-BoldMT") bilgisayardaki yazı tipi adı.
pub fn family(name: &str, flags: i32) -> String {
    re!(PREFIX, r"^[A-Z]{6}\+");
    re!(MATH, r"(?i)^(?:cmmi|cmsy|cmex|msam|msbm)|cambria\s*math");
    re!(TEX, r"(?i)^(?:cm|sf|lm)[a-z]{1,5}[0-9]+");
    re!(TAIL, r"(?:PSMT|PS|MT)$");
    re!(LOOK, r"(?:Bold|Italic|Oblique|Regular)+$");
    re!(NONE, r"^(?:F|T|TT|C[0-9]_|Type3)?[0-9]*$");
    re!(CAMEL, r"([a-zçğıöşü])([A-Z])");
    re!(OWN, r"(?i)^(?:Arial(?: Narrow| Black)?|Calibri(?: Light)?|Cambria|Candara|Consolas|Constantia|Corbel|Courier New|Garamond|Georgia|Tahoma|Verdana|Segoe UI|Trebuchet MS|Century(?: Gothic| Schoolbook)?|Book Antiqua|Bookman Old Style|Palatino Linotype|Comic Sans MS|Franklin Gothic.*|Symbol|Wingdings.*|Aptos.*|Impact|Sylfaen)$");
    let raw = PREFIX.replace(name, "");
    if MATH.is_match(&raw) { return "Cambria Math".into() }
    if TEX.is_match(&raw) { return if raw.chars().skip(2).take(3).collect::<String>().to_lowercase().contains("tt") { "Courier New" } else { "Times New Roman" }.into() }
    let base = raw.split(['-', ',']).next().unwrap_or("");
    let base = TAIL.replace(base, "");
    let base = LOOK.replace(&base, "");
    match &*base { "TimesNewRoman" | "Times" | "NimbusRomNo9L" => return "Times New Roman".into(), "Helvetica" | "ArialMT" | "NimbusSanL" => return "Arial".into(), "CourierNew" | "Courier" => return "Courier New".into(), _ => {} }
    if NONE.is_match(&base) { return if flags & 1 != 0 { "Courier New" } else if flags & 2 != 0 { "Times New Roman" } else { "Arial" }.into() }
    let base = base.replace('_', " ");
    let own = CAMEL.replace_all(&base, "$1 $2");
    // Word'ün tanımadığı yazı tipi yerine rastgele biri gelir ve harfler dağılır; yakını yazılır.
    if OWN.is_match(&own) { return own.into_owned() }
    let like = nearest(&raw, flags);
    if ["Courier New", "Calibri", "Verdana", "Tahoma", "Segoe UI", "Trebuchet MS", "Georgia", "Times New Roman"].contains(&like.as_str()) { like } else { "Arial".into() }
}
fn is_math(font: &str, code: u32) -> bool { re!(M, "(?i)math|symbol|cmmi|cmsy|cmex"); (0x1d400..=0x1d7ff).contains(&code) || M.is_match(font) }
fn hex(c: [u32; 4]) -> Rc<str> { format!("{:02x}{:02x}{:02x}", c[0] & 255, c[1] & 255, c[2] & 255).into() }

struct Harfler { list: Vec<Ch>, turned: Vec<Rect>, slant: usize }
fn letters(d: &Belge, page: H, tp: H) -> Harfler {
    re!(SIGNFONT, "(?i)^(?:symbol|wingdings|webdings|zapf ?dingbats)");
    re!(BOLD, "(?i)bold|black|heavy|semibold|demi");
    re!(ITALIC, "(?i)italic|oblique");
    let m = d.m;
    let mut o = Harfler { list: vec![], turned: vec![], slant: 0 };
    let fix = mended(d, tp);
    let mut fonts: HashMap<Vec<u8>, (Rc<str>, bool, bool, String)> = HashMap::new();
    let mut colors: HashMap<[u32; 3], Rc<str>> = HashMap::new();
    let mut gap = false;
    for i in 0..unsafe { (m.FPDFText_CountChars)(tp) } { unsafe {
        let Some(code) = (if fix.contains(&i) { Some(0x69) } else { d.letter_code(tp, i) }) else { continue };
        if code == 2 { if let Some(l) = o.list.last().cloned() { o.list.push(Ch { c: '-', x: l.r, r: l.r + l.size * 0.33, space: false, order: i as usize, ..l }) } continue }
        if code <= 32 || code == 0xa0 { gap = true; continue }
        let mut v = [0f32; 4];
        if (m.FPDFText_GetLooseCharBox)(tp, i, v.as_mut_ptr()) == 0 { continue }
        let q = d.to_seen(page, v[0] as f64, v[1] as f64, v[2] as f64, v[3] as f64);
        let (mut ox, mut oy) = (0f64, 0f64);
        if (m.FPDFText_GetCharOrigin)(tp, i, &mut ox, &mut oy) == 0 { continue }
        let base = d.to_seen(page, ox, oy, ox, oy).y;
        let mut k = [0f32; 6];
        let mt = if (m.FPDFText_GetMatrix)(tp, i, k.as_mut_ptr()) != 0 { k.map(f64::from) } else { [1.0, 0.0, 0.0, 1.0, 0.0, 0.0] };
        let size = round((m.FPDFText_GetFontSize)(tp, i).abs() * mt[2].hypot(mt[3]) * 2.0) / 2.0;
        if !(size > 0.5 && size < 2000.0) { continue }
        // Yazının yönü sayfada görüldüğü gibi ölçülür; çapraz yazı filigrandır ve metne karışmaz.
        let l = mt[0].hypot(mt[1]);
        let l = if l == 0.0 { 1.0 } else { l };
        let way = d.to_seen(page, ox, oy, ox + mt[0] * 40.0 / l, oy + mt[1] * 40.0 / l);
        if way.h > way.w * 0.12 { if way.w < way.h * 0.12 { o.turned.push(q) } else { o.slant += 1 } continue }
        let (mut nb, mut flags) = ([0u8; 200], 0 as c_int);
        let k = (m.FPDFText_GetFontInfo)(tp, i, nb.as_mut_ptr(), 200, &mut flags) as usize;
        let raw = if k > 1 { &nb[..k.min(200) - 1] } else { &[] };
        let st = fonts.entry(raw.to_vec()).or_insert_with(|| { let n = String::from_utf8_lossy(raw).into_owned(); (family(&n, flags.max(0)).into(), BOLD.is_match(&n), ITALIC.is_match(&n) || flags > 0 && flags & 64 != 0, n) });
        let mut c = [0u32; 4];
        let [cr, cg, cb, ca] = &mut c;
        (m.FPDFText_GetFillColor)(tp, i, cr, cg, cb, ca);
        let color = colors.entry([c[0], c[1], c[2]]).or_insert_with(|| hex(c)).clone();
        // Symbol ve Wingdings işaretleri başka yazı tipinde kutu görünür.
        let sign = match code { 0xf0b7 => Some('•'), 0xf0a7 => Some('▪'), 0xf0d8 => Some('►'), 0xf0fc => Some('✓'), 0xf06f => Some('○'), 0xf0a8 => Some('□'), 0xf0e0 => Some('→'), _ => None };
        let font = if sign.is_some() || SIGNFONT.is_match(&st.0) { "Arial".into() } else { st.0.clone() };
        o.list.push(Ch { c: sign.or_else(|| char::from_u32(code)).unwrap_or('\u{fffd}'), x: q.x, r: q.x + q.w, top: q.y, bottom: q.y + q.h, base, size, font, bold: st.1 || (m.FPDFText_GetFontWeight)(tp, i) >= 600, italic: st.2, color, space: gap, math: is_math(&st.3, code), order: i as usize });
        gap = false;
    } }
    let turn: HashMap<usize, (Rect, f64, bool)> = yon::lines(d, page, tp).lines.into_iter().flatten().map(|h| (h.id as usize, (h.rect, h.base(), h.gap))).collect();
    if !turn.is_empty() { for c in &mut o.list { if let Some(&(r, base, gap)) = turn.get(&c.order) { *c = Ch { x: r.x, r: r.x + r.w, top: r.y, bottom: r.y + r.h, base, space: gap, ..c.clone() } } } }
    o
}

#[derive(Default)]
struct Ink { across: Vec<Bar>, down: Vec<Bar>, fills: Vec<Area>, dots: Vec<Area>, art: Vec<Rect>, pictures: Vec<(Rect, f64)> }
/// Çizgiler, dolgular, serbest çizimler ve resimler. Form içindekiler de gezilir.
fn ink(d: &Belge, page: H) -> Ink {
    type M = [f64; 6];
    fn mul(a: M, b: M) -> M { [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]] }
    fn walk(d: &Belge, page: H, list: Vec<H>, at: M, depth: usize, out: &mut Ink) {
        let m = d.m;
        for o in list { unsafe {
            let kind = d.kind(o);
            if kind == FORM {
                if depth < 5 && let Some(own) = d.matrix(o) { walk(d, page, (0..(m.FPDFFormObj_CountObjects)(o)).map(|k| (m.FPDFFormObj_GetObject)(o, k as c_ulong)).collect(), mul(own, at), depth + 1, out) }
                continue
            }
            if kind == 1 { continue }
            let Some(b) = d.bounds(o) else { continue };
            let c = [(b.l, b.b), (b.r, b.b), (b.l, b.t), (b.r, b.t)].map(|(x, y)| (x * at[0] + y * at[2] + at[4], x * at[1] + y * at[3] + at[5]));
            let (lo, hi) = (|f: fn(&(f64, f64)) -> f64| c.iter().map(f).fold(f64::INFINITY, f64::min), |f: fn(&(f64, f64)) -> f64| c.iter().map(f).fold(f64::NEG_INFINITY, f64::max));
            let q = d.to_seen(page, lo(|p| p.0), hi(|p| p.1), hi(|p| p.0), lo(|p| p.1));
            if kind == IMAGE { let (mut w, mut h) = (0u32, 0u32); let px = if (m.FPDFImageObj_GetImagePixelSize)(o, &mut w, &mut h) != 0 { w as f64 } else { 0.0 }; if q.w > 4.0 && q.h > 4.0 { out.pictures.push((q, px)) } continue }
            if kind != 2 { if q.w > 8.0 && q.h > 8.0 { out.art.push(q) } continue }
            let (mut fill, mut stroke) = (0, 0);
            let drawn = if (m.FPDFPath_GetDrawMode)(o, &mut fill, &mut stroke) != 0 { [fill != 0, stroke != 0] } else { [true, false] };
            if drawn == [false; 2] { continue }
            let paint = |edge: bool| { let mut c = [0u32; 4]; let [r, g, b, a] = &mut c; ((if edge { m.FPDFPageObj_GetStrokeColor } else { m.FPDFPageObj_GetFillColor })(o, r, g, b, a) != 0).then_some(c) };
            if drawn[0] && paint(false).is_some_and(|c| c[3] == 0) { continue }
            let color = paint(drawn[1] && !drawn[0]).map_or("000000".into(), hex);
            if q.w.min(q.h) > 1.5 && q.w.max(q.h) < 7.0 && (q.w - q.h).abs() < 1.0 { out.dots.push(Area { r: q, color: color.clone(), behind: false }) }
            let flat = |c: &Rc<str>, at: f64| Bar { a: q.x, b: q.x + q.w, at, color: c.clone() };
            let tall = |c: &Rc<str>, at: f64| Bar { a: q.y, b: q.y + q.h, at, color: c.clone() };
            if q.w <= 2.2 || q.h <= 2.2 {
                if q.h <= 2.2 { out.across.push(flat(&color, q.y + q.h / 2.0)) }
                if q.w <= 2.2 { out.down.push(tall(&color, q.x + q.w / 2.0)) }
                continue
            }
            // Yalnızca yatay ve dikey kenarlardan oluşan yol, çizgi ya da kutudur.
            let n = (m.FPDFPath_CountSegments)(o);
            let mut pts: Vec<(f32, f32, c_int)> = vec![];
            for s in 0..n.min(400) { let g = (m.FPDFPath_GetPathSegment)(o, s); let (mut x, mut y) = (0f32, 0f32); if (m.FPDFPathSegment_GetPoint)(g, &mut x, &mut y) != 0 { pts.push((x, y, (m.FPDFPathSegment_GetType)(g))) } }
            let plain = n <= 400 && pts.iter().enumerate().all(|(k, p)| p.2 == 2 || p.2 == 0 && (k == 0 || pts[k - 1].2 == 2 || (p.0 as f64 - pts[k - 1].0 as f64).abs() < 0.01 || (p.1 as f64 - pts[k - 1].1 as f64).abs() < 0.01));
            if !plain { out.art.push(q); continue }
            if drawn[0] { if n <= 6 { if &*color != "ffffff" { out.fills.push(Area { r: q, color, behind: false }) } } else { out.art.push(q) } }
            if drawn[1] {
                let edge = paint(true).map_or("000000".into(), hex);
                if n <= 6 && pts.len() >= 4 { out.across.extend([flat(&edge, q.y), flat(&edge, q.y + q.h)]); out.down.extend([tall(&edge, q.x), tall(&edge, q.x + q.w)]) } else { out.art.push(q) }
            }
        } }
    }
    let mut out = Ink::default();
    walk(d, page, d.objects(page), [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], 0, &mut out);
    out
}
fn cmp(a: f64, b: f64) -> std::cmp::Ordering { a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal) }
fn low(v: impl IntoIterator<Item = f64>) -> f64 { v.into_iter().fold(f64::INFINITY, f64::min) }
fn high(v: impl IntoIterator<Item = f64>) -> f64 { v.into_iter().fold(f64::NEG_INFINITY, f64::max) }
/// Uç uca gelen parçalar tek çizgi olur.
fn fuse(mut list: Vec<Bar>) -> Vec<Bar> {
    loop {
        list.sort_by(|a, b| cmp(a.at, b.at).then(cmp(a.a, b.a)));
        let n = list.len();
        let mut out: Vec<Bar> = vec![];
        for l in list { match out.iter_mut().find(|q| (q.at - l.at).abs() < 1.2 && l.a <= q.b + 2.0 && l.b >= q.a - 2.0) { Some(o) => { o.a = o.a.min(l.a); o.b = o.b.max(l.b) } None => out.push(l) } }
        // Sıra yüzünden ayrı kalmış parçalar için yeniden geçilir.
        if out.len() >= n || out.len() < 2 { return out }
        list = out;
    }
}
pub fn overlap(a: f64, b: f64, c: f64, d: f64) -> f64 { b.min(d) - a.max(c) }
fn holds(r: &Rect, x: f64, y: f64, by: f64) -> bool { x >= r.x - by && x <= r.x + r.w + by && y >= r.y - by && y <= r.y + r.h + by }
fn join(a: Rect, b: Rect) -> Rect { let (x, y) = (a.x.min(b.x), a.y.min(b.y)); Rect { x, y, w: (a.x + a.w).max(b.x + b.w) - x, h: (a.y + a.h).max(b.y + b.h) - y } }
fn across_of(a: &Rect, b: &Rect) -> f64 { overlap(a.x, a.x + a.w, b.x, b.x + b.w) }
fn down_of(a: &Rect, b: &Rect) -> f64 { overlap(a.y, a.y + a.h, b.y, b.y + b.h) }
fn touch(a: &Rect, b: &Rect, by: f64) -> bool { across_of(a, b) > -by && down_of(a, b) > -by }
/// Birbirine değen dikdörtgenler tek bölge olur.
fn cluster(mut out: Vec<Rect>, by: f64) -> Vec<Rect> {
    loop {
        let mut again = false;
        let mut next: Vec<Rect> = vec![];
        for r in out { match next.iter_mut().find(|q| touch(q, &r, by)) { Some(q) => { *q = join(*q, r); again = true } None => next.push(r) } }
        out = next;
        if !again { return out }
    }
}
re!(BULLET, r"(?i)^(?:[•▪●◦‣·*–—\u{2212}\u{f0b7}\u{f0a7}\u{f0d8}o-]|\(?[0-9]{1,3}[.)]|\(?[a-zçğıöşü][.)]|\[[0-9]{1,3}\])$");
re!(MARK, r"(?i)^(?:[•▪●◦‣\u{f0b7}\u{f0a7}\u{f0d8}]|\[[0-9]{1,3}\]|\(?[0-9]{1,3}[.)]\s|\(?[a-zçğıöşü]\)\s)");
re!(DOTS, r"\s*(?:\.\s?){4,}\s*(\S{1,8})?$");
fn bulleted(s: &Seg) -> bool { BULLET.is_match(trim(&said(&s.runs))) }

/// Aynı taban çizgisindeki harfler. Üst ve alt simgeler komşu satırlarına katılır.
fn to_rows(chars: &[Ch], bars: &[Bar]) -> Vec<Row> {
    struct Sira<'a> { base: f64, size: f64, list: Vec<&'a Ch>, gone: bool }
    let mut sorted: Vec<&Ch> = chars.iter().collect();
    sorted.sort_by(|a, b| cmp(a.base, b.base));
    let mut rows: Vec<Sira> = vec![];
    for c in sorted {
        match rows.iter_mut().rfind(|q| (q.base - c.base).abs() < 0.16 * q.size.max(c.size) && q.size.min(c.size) > 0.55 * q.size.max(c.size)) {
            Some(r) => { r.list.push(c); if c.size > r.size { r.size = c.size; r.base = c.base } }
            None => rows.push(Sira { base: c.base, size: c.size, list: vec![c], gone: false })
        }
    }
    let mut lift: HashMap<usize, i8> = HashMap::new();
    let edge = (low(chars.iter().map(|c| c.x)), high(chars.iter().map(|c| c.r)));
    let mut order: Vec<usize> = (0..rows.len()).collect();
    order.sort_by(|a, b| cmp(rows[*a].size, rows[*b].size));
    for i in order {
        let r = &rows[i];
        let host = (0..rows.len()).filter(|&j| { let q = &rows[j]; j != i && !q.gone && q.size > r.size * 1.2 && r.base > q.base - q.size * 0.75 && r.base < q.base + q.size * 0.4 && r.list.iter().all(|c| q.list.iter().any(|h| c.x < h.r + q.size && c.r > h.x - q.size)) })
            .min_by(|a, b| cmp((rows[*a].base - r.base).abs(), (rows[*b].base - r.base).abs()));
        let Some(host) = host else { continue };
        let up = if r.base < rows[host].base { 1 } else { -1 };
        let list = std::mem::take(&mut rows[i].list);
        for c in &list { lift.insert(c.order, up); }
        rows[i].gone = true;
        rows[host].list.extend(list);
    }
    let mut out: Vec<Row> = rows.into_iter().filter(|r| !r.gone).map(|Sira { base, size, mut list, .. }| {
        list.sort_by(|a, b| cmp(a.x, b.x).then(a.order.cmp(&b.order)));
        let mut segs: Vec<Seg> = vec![];
        let mut whole = false;
        let mut word = 0.0;
        let mut last: Option<&Ch> = None;
        for c in &list {
            let gap = last.map_or(0.0, |l| c.x - l.r);
            let item = segs.len() == 1 && gap > size * 0.6 && bulleted(&segs[0]);
            if segs.is_empty() || item || gap > (size * 1.6).max(9.0) { segs.push(Seg { x: c.x, right: c.r, runs: vec![], pic: None, lead: 0.0 }); whole = false; word = c.x }
            let s = segs.last_mut().unwrap();
            let under = bars.iter().any(|b| b.at > base && b.at < base + size * 0.28 && b.a < c.x + 1.5 && b.b > c.r - 1.5);
            let rise = lift.get(&c.order).copied().unwrap_or(0);
            let st = Run { text: c.c.into(), font: c.font.clone(), size: if rise != 0 { size } else { c.size }, bold: c.bold, italic: c.italic, color: c.color.clone(), under, rise };
            let space = !s.runs.is_empty() && (gap > size * 0.24 || c.space && gap > -size * 0.35);
            match s.runs.last_mut() {
                Some(r) if like(r, &st) => { if space { r.text.push(' ') } r.text.push(c.c) }
                r => { if let Some(r) = r && space { r.text.push(' ') } s.runs.push(st) }
            }
            if space { whole = true; word = c.x }
            if !whole { s.lead = c.r - s.x }
            s.right = s.right.max(c.r);
            // Sağdan sola satırın ilk sözcüğü sağ uçtakidir.
            if yon::rtl(c.c) { s.lead = s.right - word }
            last = Some(c);
        }
        let mut back = 0;
        for s in &mut segs {
            let seen: Vec<(usize, char)> = s.runs.iter().enumerate().flat_map(|(i, r)| r.text.chars().map(move |c| (i, c))).collect();
            if !seen.iter().any(|t| yon::rtl(t.1)) { back -= seen.iter().any(|t| t.1.is_alphabetic()) as i32; continue }
            let (rtl, said) = yon::read(&seen, |t| t.1, (s.x, s.right), edge);
            back += if rtl { 1 } else { -1 };
            let mut runs: Vec<Run> = vec![];
            for ((i, _), c) in said { match runs.last_mut() { Some(r) if like(r, &s.runs[i]) => r.text.push(c), _ => runs.push(Run { text: c.into(), ..s.runs[i].clone() }) } }
            s.runs = runs;
        }
        Row { rtl: back > 0, x: segs[0].x, right: high(segs.iter().map(|s| s.right)), base, size, segs, top: low(list.iter().map(|c| c.top)), bottom: high(list.iter().map(|c| c.bottom)), hang: None }
    }).collect();
    out.sort_by(|a, b| cmp(a.base, b.base).then(cmp(a.x, b.x)));
    out
}
fn like(a: &Run, b: &Run) -> bool { a.font == b.font && (a.size - b.size).abs() < 0.6 && a.bold == b.bold && a.italic == b.italic && a.color == b.color && a.under == b.under && a.rise == b.rise }
pub fn said(runs: &[Run]) -> String { runs.iter().map(|r| r.text.as_str()).collect() }
fn row_text(r: &Row) -> String { r.segs.iter().map(|s| said(&s.runs)).collect::<Vec<_>>().join(" ") }
/// Türkçe küçük harf.
pub fn lower(s: &str) -> String { s.replace('İ', "i").replace('I', "ı").to_lowercase() }

/// Sözcüğün satır sonunda tireyle bölünüp bölünmediğini belgenin kendisi söyler: aynı sözcük başka yerde tireliyse tire kalır.
fn glue(to: &mut Vec<Run>, next: &[Run], kept: &HashSet<String>) {
    re!(TAIL, r"(\p{L}+)-$");
    re!(LEAD, r"^\p{Ll}+");
    // Adreslerde ve art arda tireli sözcüklerde tire yazının kendisidir.
    re!(ADDRESS, r"[/:.@]\S*-$");
    re!(TIED, r"^\p{Ll}+-\p{L}");
    let (a, b) = (to.last_mut().unwrap(), &next[0]);
    let split = match (TAIL.captures(&a.text), LEAD.find(&b.text)) { (Some(t), Some(l)) => !ADDRESS.is_match(&a.text) && !TIED.is_match(&b.text) && t[1].chars().count() > 1 && !kept.contains(&lower(&format!("{}-{}", &t[1], l.as_str()))), _ => false };
    if split { a.text.pop(); } else if !a.text.ends_with(['-', '–', '/']) && !a.text.ends_with(blank) { a.text.push(' ') }
    for r in next { let l = to.last_mut().unwrap(); if like(l, r) { l.text += &r.text } else { to.push(r.clone()) } }
}
fn starts_small(s: &str) -> bool { re!(S, r"^\p{Ll}"); S.is_match(s) }
/// Satırları paragraflara böler. `l` ve `r`, yazının durduğu bölgenin kenarlarıdır.
fn to_texts(rows: &[Row], l: f64, r: f64, page: usize, kept: &HashSet<String>, usual: f64) -> Vec<Text> {
    re!(RULER, r"^[-=_*.\s]{6,}$");
    let mut out: Vec<Text> = vec![];
    let wide = r - l;
    for row in rows {
        let mut line = row.clone();
        // Sağdan sola satır aynadaki yeriyle ölçülür; Word'de de o paragrafın "solu" sağ kenardır.
        if line.rtl {
            let flip = |x: &mut f64, right: &mut f64| (*x, *right) = (l + r - *right, l + r - *x);
            flip(&mut line.x, &mut line.right);
            line.segs.reverse();
            for s in &mut line.segs { flip(&mut s.x, &mut s.right) }
        }
        // Madde işareti, ardındaki yazıyla aynı satırdır.
        if line.segs.len() > 1 && line.segs[0].pic.is_none() && line.segs[1].pic.is_none() && bulleted(&line.segs[0]) {
            let b = line.segs.remove(1);
            let a = &mut line.segs[0];
            a.runs.last_mut().unwrap().text.push('\t');
            a.right = b.right; a.runs.extend(b.runs);
            line.hang = Some(b.x);
        }
        // Noktalı satırda numara ayrı parça kalmış olabilir.
        let whole = row_text(&line);
        let (pic, many) = (line.segs.iter().any(|s| s.pic.is_some()), line.segs.len() > 1);
        let runs: Vec<Run> = line.segs.iter().enumerate().flat_map(|(i, s)| { let gap = (i > 0).then(|| s.runs.first().map(|f| Run { text: " ".into(), ..f.clone() }).unwrap_or(Run { text: " ".into(), font: "".into(), size: 0.0, bold: false, italic: false, color: "".into(), under: false, rise: 0 })); gap.into_iter().chain(s.runs.iter().cloned()) }).collect();
        let start = |runs: Vec<Run>, line: Row| Text { left: line.x - l, rows: vec![line], runs, align: Side::Left, first: 0.0, right: 0.0, pitch: 0.0, before: 0.0, after: 0.0, leader: None, tabs: None, segs: None, level: 0, page, joined: false, start: false, tie: false, fill: None };
        if !pic && let Some(dots) = DOTS.captures(&whole) {
            let mut flat = runs.clone();
            let mut cut = whole[dots.get(0).unwrap().start()..].chars().count();
            let mut tail: Vec<Run> = vec![];
            let number = dots.get(1).map_or("", |x| x.as_str());
            while cut > 0 && let Some(x) = flat.last_mut() {
                let len = x.text.chars().count();
                let n = cut.min(len);
                if tail.is_empty() { tail.push(Run { text: number.into(), ..x.clone() }) }
                x.text = x.text.chars().take(len - n).collect();
                cut -= n;
                if x.text.is_empty() { flat.pop(); }
            }
            let more = out.last().is_some_and(|p| { let prev = p.rows.last().unwrap(); p.leader.is_none() && p.segs.is_none() && line.base - prev.base < line.size * 2.2 && (flat.is_empty() || { let t = said(&flat); starts_small(&t) || t.starts_with('(') }) && p.rows.len() < 4 });
            if more { let p = out.last_mut().unwrap(); if !flat.is_empty() { glue(&mut p.runs, &flat, kept) } p.rows.push(line); p.leader = Some(tail); continue }
            if !flat.is_empty() { let mut t = start(flat, line); t.leader = Some(tail); out.push(t); continue }
        }
        if pic || many { let segs = line.segs.clone(); let mut t = start(runs, line); t.segs = Some(segs); out.push(t); continue }
        if let Some(p) = out.last_mut() && p.segs.is_none() && p.leader.is_none() {
            let prev = p.rows.last().unwrap();
            let step = line.base - prev.base;
            let first = said(&line.segs[0].runs);
            let word = trim(&first).split(blank).next().unwrap_or("");
            // İlk sözcük önceki satıra sığardı: satır bilerek bitirilmiş.
            let far = prev.x - l > wide * 0.35 && (prev.right - line.right).abs() < 2.0 && r - line.right < 3.0;
            let fits = far || prev.right + line.segs[0].lead + line.size * 0.22 < r - 1.5;
            let pitch = if p.pitch != 0.0 { p.pitch } else { step };
            // Sağ kenarı düz olmayan yazıda küçük harfle süren satır aynı paragraftır.
            let flows = p.rows.len() > 1 && (line.x - prev.x).abs() < 1.0 && (step - pitch).abs() < 0.6 && prev.right - prev.x > wide * 0.5 && starts_small(word);
            let heavy = |x: &Row| x.segs.iter().all(|s| s.runs.iter().all(|q| q.bold || trim(&q.text).is_empty()));
            let mid = |x: &Row| ((x.x + x.right) / 2.0 - (l + r) / 2.0).abs() < 4.0;
            let centered = mid(&line) && line.x - l > 8.0 && mid(prev);
            let inner = if p.rows.len() > 1 { p.rows[1].x } else { prev.hang.unwrap_or(line.x) };
            let indented = (line.x - inner).abs() > 4.0 && !centered && !(p.rows.len() == 1 && (line.x - prev.x).abs() < 4.0);
            let jump = p.rows.len() == 1 && (line.x - prev.x).abs() > 80.0 && !centered;
            let ruler = RULER.is_match(&row_text(&line)) || RULER.is_match(&row_text(prev));
            if line.rtl == prev.rtl && !ruler && step > 0.0 && step < line.size.max(prev.size) * 2.4 && step < pitch * 1.2 + 0.5 && (line.size - prev.size).abs() < 1.0 && (!fits || flows) && !indented && !jump && (heavy(&line) == heavy(prev) || starts_small(word) && (line.x - inner).abs() < 1.0) && !(MARK.is_match(&format!("{word} ")) && line.x <= p.rows[0].x + 2.0 && (line.x < inner - 2.0 || MARK.is_match(&said(&p.runs)))) {
                glue(&mut p.runs, &line.segs[0].runs, kept);
                if p.pitch == 0.0 { p.pitch = step }
                p.rows.push(line);
                continue
            }
        }
        out.push(start(runs, line));
    }
    for p in &mut out {
        let n = p.rows.len();
        let (ax, aright, hang) = (p.rows[0].x, p.rows[0].right, p.rows[0].hang);
        let (x, right) = (low(p.rows.iter().map(|q| q.x)), high(p.rows.iter().map(|q| q.right)));
        let body = if n > 1 { low(p.rows[1..].iter().map(|q| q.x)) } else { hang.unwrap_or(ax) };
        p.left = (body - l).max(0.0); p.first = ax - body;
        if let Some(h) = hang && (h - body).abs() > 1.0 { p.tabs = Some(vec![h - l]) }
        if p.leader.is_some() { p.left = (x - l).max(0.0); p.first = 0.0; if n > 1 { p.right = (r - high(p.rows[..n - 1].iter().map(|q| q.right)) - 2.0).max(0.0) } continue }
        if let Some(segs) = &p.segs {
            p.left = (ax - l).max(0.0); p.first = 0.0;
            if segs.len() < 2 && ((ax + aright) / 2.0 - (l + r) / 2.0).abs() < 6.0 { p.align = Side::Center; p.left = 0.0 } else { p.tabs = Some(segs[1..].iter().map(|s| s.x - l).collect()) }
            if segs.iter().any(|s| s.pic.is_some()) { p.right = -14.0 }
            continue
        }
        let mid = p.rows.iter().all(|q| ((q.x + q.right) / 2.0 - (l + r) / 2.0).abs() < 4.0);
        let even = n > 1 && p.rows[..n - 1].iter().all(|q| (q.right - aright).abs() < 1.5);
        if mid && ax.max(p.rows[n - 1].x) - l > 6.0 && !(even && n > 2 && (p.rows[1].x - l).abs() < 2.0 && ax > p.rows[1].x + 4.0) { p.align = Side::Center; p.left = 0.0; p.first = 0.0; if n > 1 { let side = ((wide - (right - x)) / 2.0 - 3.0).max(0.0); p.left = side; p.right = side } }
        else if r - right < 2.0 && ax - l > wide * 0.35 && (n == 1 || p.rows.iter().all(|q| r - q.right < 2.0)) { p.align = Side::Right; p.left = 0.0; p.first = 0.0 }
        else if even && r - right < 3.0 { p.align = Side::Both }
        else if n > 1 && r - right > 8.0 { p.right = (r - right - 4.0).max(0.0) }
        // Satırı tam dolduran yazı, Word'ün küçük genişlik farkı yüzünden ikinci satıra taşmasın.
        if n == 1 && p.align == Side::Left && r - right < 3.0 { p.right = -8.0 }
        if n == 1 && p.align == Side::Left && hang.is_none() && usual > 6.0 && (p.left - usual).abs() < 2.5 { p.first = p.left; p.left = 0.0 }
    }
    out
}

struct Goz { row: usize, col: usize, rows: usize, cols: usize, sides: [bool; 4] }
struct Izgara { color: Rc<str>, r: Rect, xs: Vec<f64>, ys: Vec<f64>, cells: Vec<Goz>, inside: Vec<Vec<Row>>, fills: Vec<Option<Rc<str>>> }
/// Kesişen yatay ve dikey çizgilerden tablo; birleşik hücreler tanınır.
fn to_grids(across: &[Bar], down: &[Bar], width: f64, height: f64) -> Vec<Izgara> {
    let hs0: Vec<&Bar> = across.iter().filter(|b| b.b - b.a > 6.0).collect();
    let vs0: Vec<&Bar> = down.iter().filter(|b| b.b - b.a > 6.0).collect();
    let cross = |h: &Bar, v: &Bar| v.at > h.a - 2.5 && v.at < h.b + 2.5 && h.at > v.a - 2.5 && h.at < v.b + 2.5;
    let (mut lh, mut lv) = (vec![true; hs0.len()], vec![true; vs0.len()]);
    let mut out = vec![];
    for s in 0..hs0.len() {
        if !lh[s] { continue }
        lh[s] = false;
        let (mut hs, mut vs) = (vec![hs0[s]], vec![]);
        loop {
            let mut grew = false;
            for (i, v) in vs0.iter().enumerate() { if lv[i] && hs.iter().any(|h| cross(h, v)) { vs.push(*v); lv[i] = false; grew = true } }
            for (i, h) in hs0.iter().enumerate() { if lh[i] && vs.iter().any(|v| cross(h, v)) { hs.push(*h); lh[i] = false; grew = true } }
            if !grew { break }
        }
        let spots = |l: &[&Bar]| { let mut a: Vec<f64> = l.iter().map(|b| b.at).collect(); a.sort_by(|x, y| cmp(*x, *y)); (0..a.len()).filter(|&i| i == 0 || a[i] - a[i - 1] > 2.5).map(|i| a[i]).collect::<Vec<_>>() };
        let (xs, ys) = (spots(&vs), spots(&hs));
        if xs.len() < 2 || ys.len() < 2 { continue }
        let r = Rect { x: xs[0], y: ys[0], w: xs[xs.len() - 1] - xs[0], h: ys[ys.len() - 1] - ys[0] };
        if r.w < 20.0 || r.h < 8.0 || xs.len() == 2 && ys.len() == 2 && r.w * r.h > width * height * 0.6 { continue }
        let wall_v = |x: f64, y0: f64, y1: f64| vs.iter().any(|v| (v.at - x).abs() < 2.5 && overlap(v.a, v.b, y0, y1) > (y1 - y0) * 0.6);
        let wall_h = |y: f64, x0: f64, x1: f64| hs.iter().any(|h| (h.at - y).abs() < 2.5 && overlap(h.a, h.b, x0, x1) > (x1 - x0) * 0.6);
        let (nr, nc) = (ys.len() - 1, xs.len() - 1);
        let mut used = vec![vec![false; nc]; nr];
        let mut cells = vec![];
        for i in 0..nr { for j in 0..nc {
            if used[i][j] { continue }
            let (mut cs, mut rs) = (1, 1);
            while j + cs < nc && !used[i][j + cs] && !wall_v(xs[j + cs], ys[i], ys[i + 1]) { cs += 1 }
            while i + rs < nr && { let q = i + rs; (j..j + cs).all(|k| !(used[q][k] || wall_h(ys[q], xs[k], xs[k + 1]) || k > j && wall_v(xs[k], ys[q], ys[q + 1]))) } { rs += 1 }
            for row in &mut used[i..i + rs] { row[j..j + cs].fill(true) }
            cells.push(Goz { row: i, col: j, rows: rs, cols: cs, sides: [wall_h(ys[i], xs[j], xs[j + cs]), wall_v(xs[j + cs], ys[i], ys[i + rs]), wall_h(ys[i + rs], xs[j], xs[j + cs]), wall_v(xs[j], ys[i], ys[i + rs])] });
        } }
        let tones: Vec<&Rc<str>> = hs.iter().chain(&vs).map(|b| &b.color).collect();
        let count = |t: &str| tones.iter().filter(|x| ****x == *t).count();
        let color = tones.iter().rev().max_by_key(|t| count(t)).unwrap();
        out.push(Izgara { color: (*color).clone(), r, xs, ys, cells, inside: vec![], fills: vec![] });
    }
    out
}

type Sutun = (f64, f64);
/// Çizgisiz tablo: alt alta satırlarda sütunları hizalı parçalar.
fn loose(rows: &[Row], from: usize) -> Option<(usize, Vec<Sutun>, Vec<Vec<Row>>)> {
    let many = |r: &Row| r.segs.len() > 1 && !r.segs.iter().any(|s| s.pic.is_some()) && !DOTS.is_match(&row_text(r)) && !bulleted(&r.segs[0]);
    if !many(&rows[from]) { return None }
    let mut cols: Vec<Sutun> = vec![];
    let mut lines: Vec<Vec<Row>> = vec![];
    let mut to = from;
    'rows: while to < rows.len() {
        let r = &rows[to];
        if to > from && r.base - rows[to - 1].base > r.size.max(rows[to - 1].size) * 3.0 { break }
        if many(r) {
            let mut next = cols.clone();
            for (i, s) in r.segs.iter().enumerate() {
                let hit: Vec<usize> = (0..next.len()).filter(|k| overlap(next[*k].0, next[*k].1, s.x, s.right) > 0.0).collect();
                if hit.len() > 1 || hit.len() == 1 && r.segs.iter().enumerate().any(|(k, q)| k != i && overlap(next[hit[0]].0, next[hit[0]].1, q.x, q.right) > 0.0) { break 'rows }
                match hit.first() { Some(h) => { let c = &mut next[*h]; *c = (c.0.min(s.x), c.1.max(s.right)) } None => next.push((s.x, s.right)) }
            }
            next.sort_by(|a, b| cmp(a.0, b.0));
            cols = next;
            lines.push(vec![r.clone()]);
            to += 1;
            continue
        }
        let s = &r.segs[0];
        if r.segs.len() == 1 && s.pic.is_none() && !lines.is_empty() && r.base - rows[to - 1].base < r.size * 1.7
            && let Some(i) = cols.iter().position(|c| overlap(c.0, c.1, s.x, s.right) > 0.0)
            && (cols[i].0 - s.x).abs() < 3.0 && (i > 0 || s.right < cols.get(1).map_or(0.0, |c| c.0)) { cols[i].1 = cols[i].1.max(s.right); lines.last_mut().unwrap().push(r.clone()); to += 1; continue }
        break
    }
    // Sonradan genişleyen sütunlar birbirine değiyorsa bu bir tablo değildir.
    if cols.windows(2).any(|w| w[1].0 < w[0].1 + 2.0) { return None }
    (cols.len() > 1 && (lines.len() > 2 || lines.len() > 1 && cols.len() > 2)).then_some((to, cols, lines))
}

pub struct Raw { back: Vec<Pic>, fills: Vec<Area>, paper: bool, width: f64, height: f64, rows: Vec<Row>, grids: Vec<Rc<Izgara>>, across: Vec<Bar> }
fn tone(c: &str, i: usize) -> u8 { u8::from_str_radix(&c[i * 2..i * 2 + 2], 16).unwrap_or(0) }
fn jpeg_of(w: usize, h: usize, data: Vec<u8>, q: u32) -> Vec<u8> { resim::jpeg(&Resim { w, h, data }, q) }

/// Sayfayı harf ve çizgilerden satırlara, tablolara ve şekillere ayırır.
pub fn read_page(d: &Belge, index: usize) -> R<Raw> {
    let (Harfler { list, mut turned, slant }, mut a, (width, height)) = d.with_text(index, |page, tp| Ok((letters(d, page, tp), ink(d, page), d.size_of(page))))?;
    let (across, down) = (fuse(a.across.clone()), fuse(a.down.clone()));
    // Saydam ya da başka çizimin altında kalan dolgu sayfada görünmez; görüntüde o renk yoksa sayılmaz.
    if !a.fills.is_empty() {
        let b = d.render(index, 0.5, View::default())?;
        let k = b.width as f64 / width;
        a.fills.retain(|f| {
            let want = [0, 1, 2].map(|i| tone(&f.color, i) as i32);
            let hit = (0..49).filter(|i| {
                let (x, y) = (((f.r.x + f.r.w * ((i % 7) as f64 + 0.5) / 7.0) * k).floor(), ((f.r.y + f.r.h * ((i / 7) as f64 + 0.5) / 7.0) * k).floor());
                let o = ((b.height as f64 - 1.0).min(y.max(0.0)) as usize * b.width as usize + (b.width as f64 - 1.0).min(x.max(0.0)) as usize) * 4;
                (0..3).all(|c| (b.data[o + c] as i32 - want[c]).abs() < 7)
            }).count();
            hit > if f.r.w * f.r.h > width * height * 0.5 { 26 } else { 16 }
        });
    }
    let area = width * height;
    // Eksenleri ve ızgarası olan çizim tablo değil, şekildir.
    let drawn: Vec<Rect> = cluster(a.art.iter().filter(|r| r.w * r.h < area * 0.85).copied().collect(), 6.0).into_iter().filter(|r| r.w > 24.0 && r.h > 14.0).collect();
    let covers = |r: &Rect, g: &Rect| across_of(r, g) > g.w * 0.7 && down_of(r, g) > g.h * 0.7;
    let (mut grids, lost): (Vec<Izgara>, Vec<Izgara>) = to_grids(&across, &down, width, height).into_iter().partition(|g| !drawn.iter().any(|r| covers(r, &g.r)));
    let inside = |r: &Rect, c: &Ch| holds(r, (c.x + c.r) / 2.0, c.base, 0.0);
    grids.retain(|g| { let any = || list.iter().any(|c| inside(&g.r, c)); if g.cells.len() > 30 && !any() { false } else { g.cells.len() > 1 || any() } });
    grids.retain(|g| {
        if g.cells.len() < 9 { return true }
        let own: Vec<Ch> = list.iter().filter(|c| inside(&g.r, c)).cloned().collect();
        let lines: Vec<(f64, f64, f64)> = to_rows(&own, &[]).iter().flat_map(|r| r.segs.iter().map(|q| (q.x, q.right, r.base - r.size * 0.3))).collect();
        let cut = lines.iter().filter(|(x, r, y)| down.iter().any(|v| v.at > x + 3.0 && v.at < r - 3.0 && v.a < *y && v.b > *y)).count();
        cut as f64 <= lines.len() as f64 * 0.3
    });
    // Çizgilerle çizilmiş barkod.
    let bars: Vec<Rect> = cluster(a.down.iter().filter(|b| b.b - b.a > 8.0 && b.b - b.a < 90.0).map(|b| Rect { x: b.at - 0.5, y: b.a, w: 1.0, h: b.b - b.a }).collect(), 3.0).into_iter()
        .filter(|q| q.w > 40.0 && a.down.iter().filter(|b| b.at >= q.x && b.at <= q.x + q.w && (b.a - q.y).abs() < 2.0 && (b.b - q.y - q.h).abs() < 2.0).count() as f64 > (q.w / 8.0).max(15.0)).collect();
    grids.retain(|g| !bars.iter().any(|q| covers(q, &g.r)));
    let in_grid = |r: &Rect| grids.iter().any(|g| holds(&g.r, r.x + r.w / 2.0, r.y + r.h / 2.0, 0.0));
    let full = |r: &Rect| r.w * r.h > area * 0.7;
    let above = |r: &Rect, c: &Ch| holds(r, (c.x + c.r) / 2.0, c.base - c.size * 0.3, 0.0);
    // Bir iki sözcüğün arkasındaki renkli kutucuk şekil değil, yazının zeminidir.
    let chip = |r: &Rect, px: f64| { if px != 0.0 || r.h > 26.0 { return false } let on: Vec<&Ch> = list.iter().filter(|c| above(r, c)).collect(); on.len() > 1 && on.iter().fold(0.0, |n, c| n + c.r - c.x) > r.w * 0.35 };
    let mut figures: Vec<(Rect, f64)> = a.pictures.iter().copied().chain(drawn.iter().chain(&bars).copied().chain(lost.iter().map(|g| g.r)).map(|r| (r, 0.0))).filter(|(r, px)| !full(r) && r.w > 6.0 && r.h > 6.0 && !chip(r, *px)).collect();
    loop {
        let mut again = false;
        let mut i = 0;
        while i < figures.len() {
            let mut j = figures.len();
            while j > i + 1 {
                j -= 1;
                let ((n, np), (q, qp)) = (figures[i], figures[j]);
                if across_of(&n, &q) <= 2.0 || down_of(&n, &q) <= 2.0 { continue }
                let u = join(n, q);
                figures[i] = (u, if np != 0.0 && qp != 0.0 { (np * u.w / n.w).max(qp * u.w / q.w) } else { 0.0 });
                figures.remove(j);
                again = true;
            }
            i += 1;
        }
        if !again { break }
    }
    // Üstüne yazı yazılmış süsleme şekil değildir: yazısız görüntüsü sayfanın arkasına konur.
    let mut back: Vec<Pic> = vec![];
    let page_rect = Rect { x: 0.0, y: 0.0, w: width, h: height };
    let crossed = |q: &Rect| list.iter().any(|c| above(q, c) && list.iter().any(|o| (o.base - c.base).abs() < 1.0 && !above(q, o) && (o.x - c.r).max(c.x - o.r) < c.size * 0.6));
    // Çerçeve ya da kesim çizgisi sayfanın bütün yazısını içine alıyorsa çizim şekil değil, formun zeminidir.
    let holds_all = |q: &Rect| list.len() > 300 && list.iter().filter(|c| above(q, c)).count() as f64 > list.len() as f64 * 0.9;
    let decor = !list.is_empty() && (figures.iter().any(|(q, px)| *px == 0.0 && q.w * q.h > area * 0.25 && holds_all(q)) || figures.iter().any(|(q, _)| q.w * q.h > area * 0.85 || q.w * q.h > area * 0.25 && crossed(q)) || figures.iter().map(|(q, _)| q.w * q.h).sum::<f64>() > area * 0.35 && figures.iter().filter(|(q, _)| crossed(q)).count() > if figures.len() > 3 { 0 } else { 1 });
    if decor {
        let b = bare_of(d, index, false)?;
        back.push(Pic { r: page_rect, data: jpeg_of(b.width as usize, b.height as usize, b.data, 88).into(), kind: "jpg", sum: false });
        figures.clear(); turned.clear();
        for f in &mut a.fills { f.behind = true }
    } else { for f in &mut a.fills {
        // Kenar çubuğu ve sayfa zemini boydan boya sürer; tablo hücresine sığmaz.
        if f.r.h < height * 0.85 || f.r.w < width * 0.06 { continue }
        f.behind = true;
        back.push(Pic { r: f.r, data: png(1, 1, &[tone(&f.color, 0), tone(&f.color, 1), tone(&f.color, 2), 255]).into(), kind: "png", sum: false });
    } }
    if slant > 2 && !decor {
        let mut b = bare_of(d, index, true)?;
        // Beyaz saydam olur.
        for p in b.data.chunks_exact_mut(4) { if p[..3].iter().all(|v| *v > 250) { p[3] = 0 } }
        back.push(Pic { r: page_rect, data: png(b.width as usize, b.height as usize, &b.data).into(), kind: "png", sum: false });
    }
    // Resmin kenarına taşan yazı satırı yazı olarak kalır, resim oradan kırpılır.
    let within = |q: &Rect, c: &Ch| holds(q, (c.x + c.r) / 2.0, (c.top + c.bottom) / 2.0, 0.0);
    for (q, _) in &mut figures { for c in &list {
        if !within(q, c) || !list.iter().any(|o| (o.base - c.base).abs() < 1.0 && !within(q, o) && (o.x - c.r).max(c.x - o.r) < c.size * 0.6) { continue }
        let (up, dn) = (c.base - c.size * 0.8, c.base + c.size * 0.3);
        if dn < q.y + q.h * 0.35 { q.h -= dn - q.y; q.y = dn } else if up > q.y + q.h * 0.65 { q.h = up - q.y }
    } }
    if list.is_empty() && a.pictures.iter().any(|p| full(&p.0)) { figures = vec![(page_rect, high(a.pictures.iter().map(|p| p.1)))] }
    for t in cluster(turned, 4.0) { match figures.iter_mut().find(|q| touch(&q.0, &t, 14.0)) { Some(q) => q.0 = join(q.0, t), None => figures.push((t, 0.0)) } }
    let mut rest: Vec<Ch> = list.iter().filter(|c| !figures.iter().any(|q| within(&q.0, c))).cloned().collect();

    // Ayrı satırda duran denklem: kesir ve kök yazıya çevrilince bozulur, görüntüsü alınır.
    struct Im { x: f64, right: f64, n: usize, math: usize, prose: bool, r: Rect }
    let marked: Vec<Im> = to_rows(&rest, &[]).iter().map(|r| {
        let signs: Vec<bool> = r.segs.iter().flat_map(|q| &q.runs).flat_map(|x| x.text.chars().filter(|c| !blank(*c)).map(|c| is_math(&x.font, c as u32))).collect();
        Im { x: r.x, right: r.right, n: signs.len(), math: signs.iter().filter(|v| **v).count(), prose: r.segs.iter().any(|q| crate::duzen::len16(&said(&q.runs)) > 20 && !q.runs.iter().all(|x| is_math(&x.font, 0))), r: Rect { x: r.x, y: r.base - r.size * 0.85, w: r.right - r.x, h: r.size * 1.1 } }
    }).collect();
    let mut sums: Vec<Rect> = vec![];
    for (i, s) in marked.iter().enumerate() {
        if (s.math as f64) < s.n as f64 * 0.5 || s.math < 1 || in_grid(&s.r) { continue }
        if marked.iter().enumerate().any(|(j, o)| j != i && o.prose && down_of(&o.r, &s.r) > s.r.h * 0.4 && overlap(o.x, o.right, s.x, s.right) > 0.0) { continue }
        sums.push(s.r);
    }
    let near = cluster(sums.iter().copied().chain(marked.iter().filter(|o| !o.prose && !in_grid(&o.r) && sums.iter().any(|s| down_of(s, &o.r) > 1.0)).map(|o| o.r)).chain(across.iter().filter(|b| b.b - b.a < width * 0.5 && sums.iter().any(|s| b.at > s.y - 6.0 && b.at < s.y + s.h + 6.0 && overlap(b.a, b.b, s.x, s.x + s.w) > -20.0)).map(|b| Rect { x: b.a, y: b.at - 0.5, w: b.b - b.a, h: 1.0 })).collect(), 3.0);
    let mut taken: Vec<Rect> = vec![];
    for s in near { match taken.iter_mut().find(|q| down_of(q, &s) > 0.0) { Some(o) => *o = join(*o, s), None => taken.push(s) } }
    let on = |q: &Rect, c: &Ch| holds(q, (c.x + c.r) / 2.0, c.base - c.size * 0.3, 1.0);
    taken.retain_mut(|q| {
        let cs: Vec<&Ch> = rest.iter().filter(|c| on(q, c)).collect();
        // Kısa satırdaki tek tük simge yazı olarak kalır.
        let bar = across.iter().any(|b| b.a > q.x - 2.0 && b.b < q.x + q.w + 2.0 && b.at > q.y && b.at < q.y + q.h && b.b - b.a < width * 0.5);
        if cs.iter().filter(|c| c.math).count() < if bar { 1 } else { 3 } { return false }
        for c in cs { let y = c.top.max(c.base - c.size); *q = join(*q, Rect { x: c.x, y, w: c.r - c.x, h: c.bottom.min(c.base + c.size * 0.35) - y }) }
        true
    });
    rest.retain(|c| !taken.iter().any(|q| on(q, c)));

    let mut shots: Vec<Pic> = vec![];
    if figures.len() + taken.len() > 0 {
        let want: Vec<(Rect, f64, bool, bool)> = figures.iter().map(|(r, px)| (*r, if *px != 0.0 { (px / r.w).clamp(1.5, 4.0) } else { 3.0 }, false, *px != 0.0)).chain(taken.iter().map(|r| (Rect { x: r.x - 1.0, y: r.y - 1.0, w: r.w + 2.0, h: r.h + 2.0 }, 4.0, true, false))).collect();
        let b = d.render(index, high(want.iter().map(|w| w.1)), View::default())?;
        let k = b.width as f64 / width;
        for (r, _, sum, photo) in want {
            let (x, y) = ((r.x * k).floor().max(0.0), (r.y * k).floor().max(0.0));
            let (w, h) = ((b.width as f64 - x).min((r.w * k).ceil()), (b.height as f64 - y).min((r.h * k).ceil()));
            if w < 2.0 || h < 2.0 { continue }
            let (xu, yu, wu, hu) = (x as usize, y as usize, w as usize, h as usize);
            let cut: Vec<u8> = (yu..yu + hu).flat_map(|i| &b.data[(i * b.width as usize + xu) * 4..(i * b.width as usize + xu + wu) * 4]).copied().collect();
            let (mut data, mut kind) = (png(wu, hu, &cut), "png");
            // Resim küçük olan biçimde saklanır; çizim ancak JPEG'i çok daha küçükse JPEG olur.
            if photo || data.len() > 300_000 { let j = jpeg_of(wu, hu, cut, 90); if (j.len() as f64) < data.len() as f64 * if photo { 1.0 } else { 0.5 } { data = j; kind = "jpg" } }
            shots.push(Pic { r: Rect { x: x / k, y: y / k, w: w / k, h: h / k }, data: data.into(), kind, sum });
        }
    }
    for g in &mut grids {
        for c in &g.cells {
            let (x0, x1, y0, y1) = (g.xs[c.col], g.xs[c.col + c.cols], g.ys[c.row], g.ys[c.row + c.rows]);
            let (own, other): (Vec<Ch>, Vec<Ch>) = rest.into_iter().partition(|q| { let (x, y) = ((q.x + q.r) / 2.0, q.base - q.size * 0.3); x >= x0 && x < x1 && y >= y0 && y < y1 });
            rest = other;
            let b = Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
            let (pics, left): (Vec<Pic>, Vec<Pic>) = shots.into_iter().partition(|s| holds(&b, s.r.x + s.r.w / 2.0, s.r.y + s.r.h / 2.0, 0.0));
            shots = left;
            let mut rows: Vec<Row> = to_rows(&own, &[]).into_iter().chain(pics.into_iter().map(picture)).collect();
            rows.sort_by(|p, q| cmp(p.top, q.top));
            g.inside.push(rows);
            g.fills.push(a.fills.iter().rfind(|q| !q.behind && across_of(&q.r, &b) > b.w * 0.8 && down_of(&q.r, &b) > b.h * 0.7).map(|q| q.color.clone()));
        }
    }
    // Yan yana şekiller tek satırdır.
    let outer: Vec<Bar> = across.iter().filter(|b| !grids.iter().any(|g| b.at > g.r.y - 1.0 && b.at < g.r.y + g.r.h + 1.0)).cloned().collect();
    let mut rows = to_rows(&rest, &outer);
    shots.sort_by(|p, q| cmp(p.r.y, q.r.y));
    for s in shots {
        let r = s.r;
        match rows.iter_mut().find(|q| q.segs.iter().all(|z| z.pic.is_some()) && overlap(q.top, q.bottom, r.y, r.y + r.h) > 0.5 * (q.bottom - q.top).min(r.h)) {
            None => rows.push(picture(s)),
            Some(o) => { o.segs.extend(picture(s).segs); o.segs.sort_by(|p, q| cmp(p.x, q.x)); o.x = o.x.min(r.x); o.right = o.right.max(r.x + r.w); o.top = o.top.min(r.y); o.bottom = o.bottom.max(r.y + r.h); o.base = o.bottom }
        }
    }
    rows.sort_by(|p, q| cmp(p.base, q.base).then(cmp(p.x, q.x)));
    // Çizim olarak konmuş madde işaretleri.
    for q in &a.dots {
        let (r, mid) = (q.r, q.r.y + q.r.h / 2.0);
        let Some(row) = rows.iter_mut().find(|w| w.segs[0].pic.is_none() && mid > w.base - w.size * 0.75 && mid < w.base + 1.0 && w.x > r.x + r.w && w.x - r.x < w.size * 2.6) else { continue };
        let dot = Run { text: "•".into(), bold: false, italic: false, color: q.color.clone(), ..row.segs[0].runs[0].clone() };
        row.segs.insert(0, Seg { x: r.x, right: r.x + r.w, lead: r.w, runs: vec![dot], pic: None });
        row.x = r.x;
    }
    let read = columns(&rows, width);
    Ok(Raw { back, width, height, across, fills: a.fills, paper: read.is_some(), grids: grids.into_iter().map(Rc::new).collect(), rows: read.unwrap_or(rows) })
}
/// Sayfanın düz yazıları çizilmeden alınmış görüntüsü; çapraz filigran kalır. `only`: yalnızca filigran.
fn bare_of(d: &Belge, index: usize, only: bool) -> R<Bitmap> {
    fn walk(d: &Belge, list: Vec<H>, depth: usize, only: bool) {
        let m = d.m;
        for o in list { unsafe {
            let kind = d.kind(o);
            if kind == FORM && depth < 5 { walk(d, (0..(m.FPDFFormObj_CountObjects)(o)).map(|k| (m.FPDFFormObj_GetObject)(o, k as c_ulong)).collect(), depth + 1, only) }
            if kind != 1 { if only && kind != FORM { (m.FPDFPageObj_SetIsActive)(o, 0); } continue }
            if !d.matrix(o).is_some_and(|v| v[0].abs().min(v[1].abs()) > 0.01) { (m.FPDFPageObj_SetIsActive)(o, 0); }
        } }
    }
    d.render_with(index, 2.0, View { bare: true, ..Default::default() }, |page| walk(d, d.objects(page), 0, only))
}
fn picture(s: Pic) -> Row { let r = s.r; Row { x: r.x, right: r.x + r.w, top: r.y, bottom: r.y + r.h, base: r.y + r.h, size: 10.0, segs: vec![Seg { x: r.x, right: r.x + r.w, runs: vec![], pic: Some(s), lead: r.w }], hang: None, rtl: false } }

/// Gazete düzeni: iki sütunlu bölüm önce sol, sonra sağ sütun olarak okunur.
fn columns(rows: &[Row], width: f64) -> Option<Vec<Row>> {
    let pieces: Vec<&Seg> = rows.iter().flat_map(|r| &r.segs).collect();
    let mut best: Option<(f64, usize)> = None;
    let mut x = width * 0.35;
    while x <= width * 0.65 {
        let wide = |s: &Seg| s.right - s.x > width * 0.22;
        let left = pieces.iter().filter(|s| s.right < x - 3.0 && wide(s) && s.right > x - width * 0.12).count();
        let right = pieces.iter().filter(|s| s.x > x + 3.0 && wide(s) && s.x < x + width * 0.12).count();
        let n = left.min(right);
        if n >= if pieces.len() == left + right { 5 } else { 8 } && n > best.map_or(0, |b| b.1) && (pieces.iter().filter(|s| s.x < x && s.right > x).count() as f64) < n as f64 * 0.6 { best = Some((x, n)) }
        x += 3.0;
    }
    let (x, _) = best?;
    let mut out = vec![];
    let (mut a, mut b): (Vec<Row>, Vec<Row>) = (vec![], vec![]);
    let part = |r: &Row, segs: Vec<Seg>| Row { x: segs[0].x, right: segs[segs.len() - 1].right, segs, ..r.clone() };
    for r in rows {
        if r.segs.iter().any(|s| s.x < x && s.right > x) { out.append(&mut a); out.append(&mut b); out.push(r.clone()); continue }
        let l: Vec<Seg> = r.segs.iter().filter(|s| s.right <= x).cloned().collect();
        let q: Vec<Seg> = r.segs.iter().filter(|s| s.x >= x).cloned().collect();
        if !l.is_empty() { a.push(part(r, l)) }
        if !q.is_empty() { b.push(part(r, q)) }
    }
    out.append(&mut a); out.append(&mut b);
    Some(out)
}
fn mode(list: &[f64]) -> Option<f64> {
    let mut n: Vec<(f64, usize)> = vec![];
    for v in list { let k = round(*v); match n.iter_mut().find(|e| e.0 == k) { Some(e) => e.1 += 1, None => n.push((k, 1)) } }
    let top = n.iter().rev().max_by_key(|e| e.1)?;
    Some(list.iter().filter(|v| round(**v) == top.0).sum::<f64>() / top.1 as f64)
}

/// Üstbilgi ve altbilgi: komşu sayfalarda aynı yerde yinelenen satır ya da sırayla artan sayfa numarası.
fn strips(raw: &mut [Raw]) -> Vec<(Vec<Row>, Vec<Row>)> {
    re!(DIGITS, "[0-9]+");
    re!(NUMBER, "(?i)^[ivxlcdm]+$|^[0-9]{1,4}$");
    struct Kenar { i: usize, base: f64, shape: String, number: bool }
    let mut gone: Vec<[Vec<usize>; 2]> = raw.iter().map(|_| Default::default()).collect();
    for (side, foot) in [(1, true), (0, false)] {
        let edge: Vec<Vec<Kenar>> = raw.iter().map(|p| p.rows.iter().enumerate().filter(|(_, r)| !r.segs.iter().any(|s| s.pic.is_some()) && if foot { r.top > p.height * 0.88 } else { r.bottom < p.height * 0.11 }).map(|(i, r)| {
            let t = row_text(r);
            Kenar { i, base: r.base, shape: trim(&DIGITS.replace_all(&t, "#")).into(), number: NUMBER.is_match(&t.chars().filter(|c| !matches!(c, '-' | '–' | '—') && !blank(*c)).collect::<String>()) }
        }).collect()).collect();
        for i in 0..raw.len() { for r in &edge[i] {
            let near = |k: isize| i.checked_add_signed(k).and_then(|j| edge.get(j));
            let twin = [-2, -1, 1, 2].iter().any(|k| near(*k).is_some_and(|e| e.iter().any(|q| (q.base - r.base).abs() < 3.0 && (q.shape == r.shape || q.number && r.number))));
            if twin || r.number && raw.len() > 1 && [-1, 1].iter().any(|k| near(*k).is_some_and(|e| e.iter().any(|q| q.number))) { gone[i][side].push(r.i) }
        } }
    }
    raw.iter_mut().zip(gone).map(|(p, g)| {
        let take = |l: &[usize]| l.iter().map(|i| p.rows[*i].clone()).collect::<Vec<_>>();
        let out = (take(&g[0]), take(&g[1]));
        let mut i = 0;
        p.rows.retain(|_| { i += 1; !g[0].contains(&(i - 1)) && !g[1].contains(&(i - 1)) });
        out
    }).collect()
}

#[derive(Clone, Copy)]
struct Frame { left: f64, right: f64, top: f64, usual: f64 }
fn frame(own: &[&Raw]) -> Frame {
    let (width, height) = (own[0].width, own[0].height);
    let rows = || own.iter().flat_map(|p| &p.rows);
    let grids = || own.iter().flat_map(|p| &p.grids);
    let lines: Vec<&Row> = own.iter().flat_map(|p| p.rows.iter().filter(|r| r.right - r.x > p.width * 0.3)).collect();
    // Kenar, satırların çoğu orada başlıyor ya da bitiyorsa kenardır; formlarda en dıştaki yazı alınır.
    let firm = |list: &[f64]| mode(list).filter(|v| list.iter().filter(|q| (**q - v).abs() < 2.0).count() as f64 >= (list.len() as f64 * 0.25).max(5.0));
    let mut outer: Vec<f64> = rows().map(|r| r.right).chain(grids().map(|g| g.r.x + g.r.w)).collect();
    outer.sort_by(|a, b| cmp(*a, *b));
    let left = firm(&lines.iter().map(|r| r.x).collect::<Vec<_>>()).unwrap_or_else(|| low(rows().map(|r| r.x).chain([72.0])));
    let long: Vec<f64> = lines.iter().filter(|r| r.right - r.x > width * 0.4).map(|r| r.right).collect();
    let right = firm(&long).or_else(|| (!outer.is_empty()).then(|| outer[((outer.len() - 1) as f64 * if outer.len() > 60 { 0.98 } else { 1.0 }).floor() as usize])).unwrap_or(width - left);
    // Girintili ilk satırlar dolu satırlardan çok olabilir; asıl kenar daha soldaysa o alınır.
    let further = mode(&lines.iter().filter(|r| r.x < left - 4.0 && lines.iter().filter(|q| (q.x - r.x).abs() < 1.0).count() as f64 > (lines.len() as f64 * 0.08).max(3.0)).map(|r| r.x).collect::<Vec<_>>());
    let real = further.unwrap_or(left).max(8.0);
    let starts: Vec<f64> = lines.iter().map(|r| r.x - real).filter(|v| *v > 6.0 && *v < 80.0).collect();
    Frame { left: real, right: (width - 8.0).min(right.max(real + width * 0.4)), usual: mode(&starts).unwrap_or(0.0), top: low(rows().map(|r| r.top).chain(grids().map(|g| g.r.y)).chain([height * 0.2])).max(8.0) }
}
/// Bütün sayfaları Word öğelerine çevirir.
pub fn to_sheets(mut raw: Vec<Raw>) -> Vec<Sheet> {
    re!(TIED, r"\p{L}+-\p{L}+");
    let edges = strips(&mut raw);
    let mut kept = HashSet::new();
    for r in raw.iter().flat_map(|p| p.rows.iter().chain(p.grids.iter().flat_map(|g| g.inside.iter().flatten()))) { for m in TIED.find_iter(&row_text(r)) { kept.insert(lower(m.as_str())); } }
    let key = |p: &Raw| (round(p.width / 4.0) as i64, round(p.height / 4.0) as i64);
    let mut frames: HashMap<(i64, i64), Frame> = HashMap::new();
    for p in &raw { let k = key(p); frames.entry(k).or_insert_with(|| frame(&raw.iter().filter(|q| key(q) == k).collect::<Vec<_>>())); }
    raw.iter().zip(edges).enumerate().map(|(page, (p, (head, foot)))| {
        let f = frames[&key(p)];
        let c = Sayfa { p, page, kept: &kept };
        let placed = c.stack(&p.rows, &p.grids, [f.left, f.right], f.usual, f.top, None, 0);
        let low = high(placed.iter().map(|x| x.bottom).chain([f.top]));
        let mut items: Vec<Item> = placed.into_iter().map(|x| x.item).collect();
        if let Some(Item::Text(t)) = items.first_mut() { t.start = true }
        // Word satırları bir iki nokta kaydırır; geniş boşluklardan pay ayrılır ki son satır ikinci sayfaya düşmesin.
        if low > p.height * 0.86 { ease(&mut items, p) }
        Sheet { width: p.width, height: p.height, top: f.top, left: f.left, right: f.right, low, items, head, foot, back: p.back.clone(), merged: false }
    }).collect()
}
fn ease(list: &mut [Item], p: &Raw) {
    // Kendi sayfasında kalması gereken sayfada geniş boşluk yoksa küçüklerden de alınır.
    for (most, keep) in [(16.0, 12.0), (6.0, 4.0)].into_iter().take(if p.back.is_empty() { 1 } else { 2 }) {
        let mut wide: Vec<&mut f64> = list.iter_mut().flat_map(|x| x.gaps()).filter(|v| **v > most).collect();
        let all = wide.iter().fold(0.0, |n, v| n + **v - keep);
        let cut = (all * 0.7).min(p.height * 0.06);
        for v in &mut wide { **v -= cut * (**v - keep) / all }
        if cut > p.height * 0.03 { break }
    }
    for x in list { if let Item::Grid(g) = x && g.loose && g.heights[0] > p.height * 0.4 { for c in &mut g.cells { ease(&mut c.text, p) } } }
}
struct Placed { top: f64, bottom: f64, item: Item }
struct Sayfa<'a> { p: &'a Raw, page: usize, kept: &'a HashSet<String> }
impl Sayfa<'_> {
    fn ruled(&self, g: &Izgara, left: f64, depth: usize) -> Placed {
        let gaps = low(g.cells.iter().enumerate().flat_map(|(i, c)| g.inside[i].iter().map(|r| r.x - g.xs[c.col])).filter(|v| *v >= 0.0));
        let pad = (if gaps.is_finite() { gaps - 0.2 } else { 5.4 }).clamp(1.0, 5.4);
        let cells = g.cells.iter().enumerate().map(|(i, c)| {
            let rows = &g.inside[i];
            let (y0, y1) = (g.ys[c.row], g.ys[c.row + c.rows]);
            let (up, dn) = if rows.is_empty() { (0.0, 0.0) } else { (low(rows.iter().map(|r| r.base - r.size * 0.9)) - y0, y1 - high(rows.iter().map(|r| r.base + r.size * 0.22))) };
            let text = rows.first().map_or(vec![], |r| self.stack(rows, &[], [g.xs[c.col] + pad, g.xs[c.col + c.cols] - pad], 0.0, if r.segs[0].pic.is_some() { r.top } else { r.base + r.size * 0.22 - r.size * 1.15 }, g.fills[i].as_deref(), depth + 1).into_iter().map(|x| x.item).collect());
            Cell { row: c.row, col: c.col, rows: c.rows, cols: c.cols, sides: c.sides, text, inset: None, fill: g.fills[i].clone(), valign: if up > 3.0 && (up - dn).abs() < ((up + dn) * 0.25).max(3.0) { "center" } else if up > dn + 4.0 { "bottom" } else { "top" } }
        }).collect();
        let steps = |v: &[f64]| v.windows(2).map(|w| w[1] - w[0]).collect();
        Placed { top: g.r.y, bottom: g.r.y + g.r.h, item: Item::Grid(Grid { x: g.r.x - left, widths: steps(&g.xs), heights: steps(&g.ys), cells, pad, before: 0.0, after: 0.0, color: Some(g.color.clone()), loose: false, open: false }) }
    }
    /// Bir bölgedeki satırları ve tabloları alt alta dizer. Yan yana bağımsız bölümler tek satırlık, çizgisiz tablo olur.
    fn stack(&self, rows: &[Row], grids: &[Rc<Izgara>], [l, r]: [f64; 2], usual: f64, from: f64, under: Option<&str>, depth: usize) -> Vec<Placed> {
        let p = self.p;
        let bands = if p.paper || depth > 3 { vec![Band::Plain(rows.to_vec(), grids.to_vec())] } else { panels(rows, grids, &p.fills) };
        let mut items: Vec<Placed> = vec![];
        for b in bands { match b {
            Band::Table(cols, lines) => {
                let all = || lines.iter().flatten();
                items.push(Placed { top: low(all().map(|q| q.base - q.size * 0.95)), bottom: high(all().map(|q| q.base + q.size * 0.3)), item: self.plain_grid(&cols, &lines, l, r) })
            }
            Band::Plain(rows, grids) => items.extend(self.plain(rows, &grids, l, r, usual, depth)),
            Band::Cols(cols) => {
                let (y0, y1) = (low(cols.iter().map(|c| c.top)), high(cols.iter().map(|c| c.bottom)));
                let back: Vec<Option<&Area>> = cols.iter().map(|c| p.fills.iter().rfind(|f| Some(&*f.color) != under && f.r.x <= c.l + 2.0 && f.r.x + f.r.w >= c.r - 2.0 && overlap(f.r.y, f.r.y + f.r.h, c.top, c.bottom) > (c.bottom - c.top) * 0.8)).collect();
                let starts: Vec<f64> = cols.iter().enumerate().map(|(i, c)| back[i].map_or(c.l, |b| b.r.x.max(if i > 0 { cols[i - 1].r } else { 0.0 }))).collect();
                let ends: Vec<f64> = cols.iter().enumerate().map(|(i, c)| starts.get(i + 1).copied().unwrap_or_else(|| (c.r + 2.0).max(back[i].map_or(c.r + 2.0, |b| p.width.min(b.r.x + b.r.w))))).collect();
                let cells = cols.iter().enumerate().map(|(i, c)| Cell { row: 0, col: i, rows: 1, cols: 1, sides: [false; 4], valign: "top", fill: back[i].filter(|b| !b.behind).map(|b| b.color.clone()), inset: Some([c.l - starts[i], (ends[i] - c.r - 3.0).max(0.0)]), text: self.stack(&c.rows, &c.grids, [c.l, c.r], 0.0, y0, back[i].map(|b| &*b.color).or(under), depth + 1).into_iter().map(|x| x.item).collect() }).collect();
                items.push(Placed { top: y0, bottom: y1, item: Item::Grid(Grid { x: starts[0] - l, widths: starts.iter().zip(&ends).map(|(a, b)| b - a).collect(), heights: vec![y1 - y0], cells, pad: 0.0, before: 0.0, after: 0.0, color: None, loose: true, open: false }) });
            }
        } }
        // Öğelerin arasındaki boşluk yazıların kendi aralığına eklenir.
        let mut y = from;
        for i in 0..items.len() {
            let (done, now) = items.split_at_mut(i);
            let prev = done.last_mut().map(|x| &mut x.item);
            let Placed { top, bottom, item } = &mut now[0];
            match item {
                Item::Text(t) => self.paint(t, under),
                // Çizgisiz tabloda satırın renkli zemini hücreye geçer.
                Item::Grid(g) if g.open => {
                    for c in &mut g.cells { for t in c.text.iter_mut().filter_map(Item::text_mut) { self.paint(t, under); if t.fill.is_some() { c.fill = t.fill.take() } } }
                    for k in 0..g.cells.len() { if g.cells[k].fill.is_none() { g.cells[k].fill = g.cells.iter().find(|q| q.row == g.cells[k].row && q.fill.is_some()).and_then(|q| q.fill.clone()) } }
                }
                _ => {}
            }
            let text = item.text().filter(|t| !t.pictured());
            let up = text.map_or(*top, line_top);
            let next = text.map_or(*bottom, |t| { let e = &t.rows[t.rows.len() - 1]; e.base + e.size * 0.22 });
            let gap = (up - y).min(p.height * 0.8).max(0.0);
            match (prev, item) {
                (Some(Item::Text(t)), Item::Grid(_)) => t.after = gap,
                (q, x) => if q.is_some() || gap > 2.0 { *x.gaps()[0] = if up < y - 40.0 { 0.0 } else { gap } }
            }
            y = next;
        }
        items
    }
    /// Renkli şeridin üstündeki yazı şeridiyle gelir; zemini alınamayan beyaz yazı okunur renge döner.
    fn paint(&self, t: &mut Text, under: Option<&str>) {
        let p = self.p;
        let row = &t.rows[0];
        let back = p.fills.iter().rfind(|f| holds(&f.r, (row.x + row.right) / 2.0, row.base - row.size * 0.3, 0.0));
        if let Some(b) = back && !b.behind && Some(&*b.color) != under && b.r.h < p.height * 0.5 && b.r.w > (row.right - row.x) * 0.9 && !t.pictured() { t.fill = Some(b.color.clone()) }
        let pale = |c: &str| (0..3).all(|i| tone(c, i) > 200);
        if t.fill.is_none() && !back.is_some_and(|b| b.behind && (b.r.w < p.width * 0.9 || !pale(&b.color))) && !p.back.iter().any(|b| b.kind == "jpg") && under.is_none_or(pale) {
            for x in t.runs.iter_mut().chain(t.segs.iter_mut().flatten().flat_map(|s| &mut s.runs)) { if !x.color.is_empty() && pale(&x.color) { x.color = "404040".into() } }
        }
    }
    fn plain(&self, mut rows: Vec<Row>, raw: &[Rc<Izgara>], left: f64, right: f64, usual: f64, depth: usize) -> Vec<Placed> {
        let p = self.p;
        let mut items: Vec<Placed> = vec![];
        // Aynı hizadaki ama taban çizgisi azıcık kayan parçalar tek satırdır.
        if !p.paper {
            let mut all: Vec<Row> = vec![];
            for q in rows {
                let pic = |r: &Row| r.segs.iter().any(|s| s.pic.is_some());
                match all.last_mut() {
                    Some(o) if !(pic(&q) || pic(o) || (o.base - q.base).abs() > 0.3 * q.size || (o.size - q.size).abs() > 1.0 || o.segs.iter().any(|s| q.segs.iter().any(|z| overlap(s.x, s.right, z.x, z.right) > -q.size))) => { o.segs.extend(q.segs); o.segs.sort_by(|m, n| cmp(m.x, n.x)); o.x = o.segs[0].x; o.right = o.right.max(q.right); o.top = o.top.min(q.top); o.bottom = o.bottom.max(q.bottom) }
                    _ => all.push(q)
                }
            }
            rows = all;
        }
        // Tablolar yazının arasına yerinde girer.
        let flush = |run: &mut Vec<Row>, items: &mut Vec<Placed>| {
            if run.is_empty() { return }
            let l = low(run.iter().map(|r| r.x));
            // Sağ sütun kendi kenarlarına göre dizilir.
            let far = high(run.iter().map(|r| r.right));
            let alone = p.paper && run.len() > 7 && (l > p.width * 0.42 && far > right - 20.0 || far < p.width * 0.58 && run.iter().filter(|r| r.right - r.x > p.width * 0.22).count() > 6);
            let (a, b) = if alone { (l, mode(&run.iter().map(|r| r.right).collect::<Vec<_>>()).unwrap()) } else { (left, right) };
            let top = run[0].top;
            items.extend(space(to_texts(run, a, b, self.page, self.kept, if alone { 0.0 } else { usual }), top).into_iter().map(|t| Placed { top: t.rows[0].top, bottom: t.rows[t.rows.len() - 1].bottom, item: Item::Text(t) }));
            run.clear();
        };
        let mut waiting: Vec<Placed> = raw.iter().map(|g| self.ruled(g, left, depth)).collect();
        waiting.sort_by(|a, b| cmp(a.top, b.top));
        let mut waiting = std::collections::VecDeque::from(waiting);
        let mut run: Vec<Row> = vec![];
        let mut i = 0;
        while i < rows.len() {
            while waiting.front().is_some_and(|w| w.top < rows[i].top) && (i == 0 || rows[i].base >= rows[i - 1].base) { flush(&mut run, &mut items); items.push(waiting.pop_front().unwrap()) }
            if let Some((to, cols, lines)) = loose(&rows, i) {
                flush(&mut run, &mut items);
                items.push(Placed { top: rows[i].top, bottom: rows[to - 1].bottom, item: self.plain_grid(&cols, &lines, left, right) });
                i = to;
                continue
            }
            if run.last().is_some_and(|b| rows[i].base < b.base - 20.0) { flush(&mut run, &mut items) }
            run.push(rows[i].clone());
            i += 1;
        }
        flush(&mut run, &mut items);
        items.extend(waiting);
        items
    }
    fn plain_grid(&self, cols: &[Sutun], lines: &[Vec<Row>], left: f64, right: f64) -> Item {
        let last = cols[cols.len() - 1];
        let xs: Vec<f64> = [cols[0].0 - 2.0].into_iter().chain(cols.windows(2).map(|w| { let mid = (w[0].1 + w[1].0) / 2.0; if mid > w[1].0 - 6.0 { mid } else { w[1].0 - 4.0 } })).chain([(last.1 + 8.0).max(right.min(last.1 + 40.0))]).collect();
        let tops: Vec<f64> = lines.iter().map(|l| l[0].base - l[0].size * 0.95).collect();
        let end = |l: &[Row]| { let r = &l[l.len() - 1]; r.base + r.size * 0.3 };
        let heights: Vec<f64> = lines.iter().enumerate().map(|(i, l)| tops.get(i + 1).copied().unwrap_or_else(|| end(l)) - tops[i]).collect();
        let line = |y0: f64, y1: f64, x: f64, r: f64| self.p.across.iter().any(|b| b.at >= y0 && b.at <= y1 && overlap(b.a, b.b, x, r) > (r - x) * 0.6);
        let mut cells = vec![];
        for (i, l) in lines.iter().enumerate() { for (j, c) in cols.iter().enumerate() {
            let on = |s: &Seg| overlap(c.0, c.1, s.x, s.right) > 0.0;
            let own: Vec<Row> = l.iter().flat_map(|r| r.segs.iter().filter(|s| on(s)).map(|s| Row { segs: vec![s.clone()], x: s.x, right: s.right, ..r.clone() })).collect();
            let above = if i > 0 { end(&lines[i - 1]) - 1.0 } else { tops[0] - 7.0 };
            let below = lines.get(i + 1).map_or(end(l) + 7.0, |n| n[0].base - n[0].size * 0.6);
            let mut text = space(to_texts(&own, c.0, c.1, self.page, self.kept, 0.0), own.first().map_or(0.0, |r| r.top));
            // Sağa dayalı sayı sütunu.
            let to_right = j > 0 && lines.iter().flatten().all(|r| r.segs.iter().all(|s| !on(s) || (s.right - c.1).abs() < 1.5)) && lines.iter().any(|q| q[0].segs.iter().any(|s| on(s) && s.x > c.0 + 3.0));
            for t in &mut text { t.left = 0.0; t.first = 0.0; t.right = 0.0; t.align = if to_right && !t.rows[0].rtl { Side::Right } else if t.align == Side::Center && c.1 - c.0 > 60.0 { Side::Center } else { Side::Left } }
            let mid = !own.is_empty() && l.len() > own.len() && ((own[0].base + own[own.len() - 1].base) / 2.0 - (l[0].base + l[l.len() - 1].base) / 2.0).abs() < 2.0;
            cells.push(Cell { row: i, col: j, rows: 1, cols: 1, text: text.into_iter().map(Item::Text).collect(), inset: None, fill: None, valign: if mid { "center" } else { "top" }, sides: [line(above, l[0].base - l[0].size * 0.6, xs[j], xs[j + 1]), false, line(end(l) - 1.0, below, xs[j], xs[j + 1]), false] });
        } }
        Item::Grid(Grid { x: xs[0] - left, widths: xs.windows(2).map(|w| w[1] - w[0]).collect(), heights, cells, pad: 2.0, before: 0.0, after: 0.0, color: None, loose: false, open: true })
    }
}
struct Column { l: f64, r: f64, top: f64, bottom: f64, rows: Vec<Row>, grids: Vec<Rc<Izgara>> }
enum Band { Plain(Vec<Row>, Vec<Rc<Izgara>>), Cols(Vec<Column>), /** Hücreleri birden çok satır olan çizgisiz tablo. */ Table(Vec<Sutun>, Vec<Vec<Row>>) }

#[derive(Clone, Copy)]
struct Kutucuk { x: f64, r: f64, top: f64, bottom: f64, base: f64, size: f64, row: usize, seg: usize, grid: Option<usize>, heavy: bool }
/// Yan yana duran ama satırları birbirini tutmayan bölümleri (kenar çubuğu, logo yanındaki yazı, iki kutu) bulur.
fn panels(rows: &[Row], grids: &[Rc<Izgara>], fills: &[Area]) -> Vec<Band> {
    type K = Kutucuk;
    let mut boxes: Vec<K> = vec![];
    for (i, row) in rows.iter().enumerate() { for (j, seg) in row.segs.iter().enumerate() {
        let at = |x: f64, r: f64, top: f64, bottom: f64, heavy: bool| K { x, r, top, bottom, base: row.base, size: row.size, row: i, seg: j, grid: None, heavy };
        boxes.push(match &seg.pic {
            Some(p) => at(p.r.x, p.r.x + p.r.w, p.r.y, p.r.y + p.r.h, !p.sum && p.r.h > 26.0),
            // Renkli şerit bütün genişliğiyle yer tutar.
            None => { let b = fills.iter().find(|f| f.r.h < row.size * 3.2 && holds(&f.r, (seg.x + seg.right) / 2.0, row.base - row.size * 0.3, 0.0)); at(b.map_or(seg.x, |b| b.r.x.min(seg.x)), b.map_or(seg.right.max(0.0), |b| (b.r.x + b.r.w).max(seg.right)), row.base - row.size * 0.75, row.base + row.size * 0.2, false) }
        });
    } }
    for (i, g) in grids.iter().enumerate() { boxes.push(K { x: g.r.x, r: g.r.x + g.r.w, top: g.r.y, bottom: g.r.y + g.r.h, base: 0.0, size: 6.0, row: usize::MAX, seg: 0, grid: Some(i), heavy: true }) }
    boxes.sort_by(|a, b| cmp(a.top, b.top));
    let mut slabs: Vec<(Vec<K>, f64)> = vec![];
    for b in boxes { match slabs.last_mut() { Some(s) if b.top < s.1 - 0.5 => { s.0.push(b); s.1 = s.1.max(b.bottom) } _ => slabs.push((vec![b], b.bottom)) } }
    fn apart(aa: &[K], bb: &[K]) -> bool {
        let y0 = low(aa.iter().map(|b| b.top)).max(low(bb.iter().map(|b| b.top)));
        let y1 = high(aa.iter().map(|b| b.bottom)).min(high(bb.iter().map(|b| b.bottom)));
        let near = |l: &[K]| -> (Vec<K>, Vec<K>) { l.iter().filter(|q| q.bottom > y0 + 1.0 && q.top < y1 - 1.0).partition(|q| !q.heavy) };
        let ((ta, ha), (tb, hb)) = (near(aa), near(bb));
        if ta.len() + ha.len() == 0 || tb.len() + hb.len() == 0 { return false }
        let (few, more) = if ta.len() < tb.len() { (&ta, &tb) } else { (&tb, &ta) };
        let matched = few.iter().filter(|q| more.iter().any(|o| (o.base - q.base).abs() < 0.25 * q.size)).count() as f64;
        if !ha.is_empty() || !hb.is_empty() {
            if ha.iter().chain(&hb).any(|q| q.grid.is_some()) { return true }
            let beside = |t: &[K], h: &[K]| t.iter().any(|q| { let y = (q.top + q.bottom) / 2.0; h.iter().any(|o| y > o.top + 2.0 && y < o.bottom - 2.0) });
            if beside(&ta, &hb) || beside(&tb, &ha) { return true }
            return !(ha.len() == hb.len() && ha.iter().zip(&hb).all(|(q, o)| overlap(q.top, q.bottom, o.top, o.bottom) > 0.6 * (q.bottom - q.top).min(o.bottom - o.top)) && matched >= few.len() as f64 * 0.6)
        }
        few.len() > 1 && matched < few.len() as f64 * 0.6
    }
    fn split(list: &[K]) -> Option<Vec<Vec<K>>> {
        let mut sorted = list.to_vec();
        sorted.sort_by(|p, q| cmp(p.x, q.x));
        let mut groups: Vec<(f64, Vec<K>)> = vec![];
        for b in sorted { match groups.last_mut() { Some(g) if b.x < g.0 + if b.grid.is_some() && g.1.iter().all(|q| q.grid.is_some()) { 1.0 } else { 7.0 } => { g.1.push(b); g.0 = g.0.max(b.r) } _ => groups.push((b.r, vec![b])) } }
        let mut i = 1;
        while i < groups.len() { if apart(&groups[i - 1].1, &groups[i].1) { i += 1 } else { let g = groups.remove(i); groups[i - 1].1.extend(g.1); groups[i - 1].0 = g.0; i = (i - 1).max(1) } }
        (groups.len() > 1).then(|| groups.into_iter().map(|g| g.1).collect())
    }
    // Parçalardan yeniden satır kurar.
    let gather = |list: &[K]| -> (Vec<Row>, Vec<Rc<Izgara>>) {
        let mut by: std::collections::BTreeMap<usize, Vec<usize>> = Default::default();
        for b in list { if b.grid.is_none() { by.entry(b.row).or_default().push(b.seg) } }
        let mut out: Vec<Row> = by.into_iter().map(|(i, own)| {
            let r = &rows[i];
            if own.len() == r.segs.len() { return r.clone() }
            let segs: Vec<Seg> = r.segs.iter().enumerate().filter(|(k, _)| own.contains(k)).map(|(_, s)| s.clone()).collect();
            let mut q = Row { x: segs[0].x, right: high(segs.iter().map(|s| s.right)), segs, ..r.clone() };
            if q.segs.iter().all(|s| s.pic.is_some()) { let pics = || q.segs.iter().filter_map(|s| s.pic.as_ref()); let (top, base) = (low(pics().map(|p| p.r.y)), high(pics().map(|p| p.r.y + p.r.h))); q.top = top; q.bottom = base; q.base = base }
            q
        }).collect();
        out.sort_by(|p, q| cmp(p.base, q.base));
        (out, list.iter().filter_map(|b| b.grid.map(|g| grids[g].clone())).collect())
    };
    // Art arda gelen, sütunları hizalı satırlar tablodur; bölümler onun üstünden atlayamaz.
    let level: Vec<i32> = slabs.iter().map(|(l, _)| {
        if l.iter().any(|b| b.heavy) { return -1 }
        let mut sorted = l.clone();
        sorted.sort_by(|p, q| cmp(p.x, q.x));
        let mut cols: Vec<Vec<K>> = vec![];
        for b in sorted { match cols.last_mut() { Some(c) if b.x < high(c.iter().map(|q| q.r)) + 2.0 => c.push(b), _ => cols.push(vec![b]) } }
        if cols.len() < 2 { return 0 }
        let tops: Vec<f64> = cols.iter().map(|c| low(c.iter().map(|b| b.top))).collect();
        let mids: Vec<f64> = cols.iter().map(|c| (low(c.iter().map(|b| b.top)) + high(c.iter().map(|b| b.bottom))) / 2.0).collect();
        if [tops, mids].iter().any(|v| high(v.iter().copied()) - low(v.iter().copied()) < 1.3) { 1 } else { -1 }
    }).collect();
    let mut fixed = vec![false; slabs.len()];
    let mut i = 0;
    while i < level.len() {
        let (mut j, mut n) = (i, 0);
        while j < level.len() && (level[j] > 0 || level[j] == 0 && level.get(j + 1) == Some(&1)) { n += level[j]; j += 1 }
        if n > 3 { let (mut a, mut b) = (i, j - 1); while level[a] < 1 { a += 1 } while level[b] < 1 { b -= 1 } fixed[a..=b].fill(true) }
        i = j + 1;
    }
    let merge = |mut l: Vec<Sutun>| { l.sort_by(|p, q| cmp(p.0, q.0)); let mut out: Vec<Sutun> = vec![]; for b in l { match out.last_mut() { Some(c) if b.0 < c.1 + 2.0 => c.1 = c.1.max(b.1), _ => out.push(b) } } out };
    let mut out: Vec<Band> = vec![];
    let mut rest: Vec<K> = vec![];
    let flush = |rest: &mut Vec<K>, out: &mut Vec<Band>| if !rest.is_empty() { let (r, g) = gather(rest); out.push(Band::Plain(r, g)); rest.clear() };
    let mut i = 0;
    while i < slabs.len() {
        let stop = (i..slabs.len()).find(|j| fixed[*j]).unwrap_or(slabs.len()).min(i + 120);
        let hit = (i..stop).rev().find_map(|j| split(&slabs[i..=j].iter().flat_map(|s| s.0.iter().copied()).collect::<Vec<_>>()).map(|h| (h, j)));
        if let Some((hit, j)) = hit {
            flush(&mut rest, &mut out);
            out.push(Band::Cols(hit.iter().map(|l| { let (rows, grids) = gather(l); Column { l: low(l.iter().map(|b| b.x)), r: high(l.iter().map(|b| b.r)), top: low(l.iter().map(|b| b.top)), bottom: high(l.iter().map(|b| b.bottom)), rows, grids } }).collect()));
            i = j + 1;
            continue
        }
        // Birkaç satırlık hücresi olan hizalı satırlar tek tablodur. Sütunları birbirine karışan satırda tablo biter.
        let mut cols: Vec<Sutun> = vec![];
        let mut to = i;
        while to < slabs.len() && level[to] == 1 {
            let own = merge(slabs[to].0.iter().map(|b| { let s = &rows[b.row].segs[b.seg]; (s.x, s.right) }).collect());
            let next = merge(cols.iter().chain(&own).copied().collect());
            if next.iter().any(|c| [&cols, &own].iter().any(|l| l.iter().filter(|q| overlap(q.0, q.1, c.0, c.1) > 0.0).count() > 1)) { break }
            cols = next;
            to += 1;
        }
        if to > i + 1 && cols.len() > 1 && slabs[i..to].iter().any(|q| q.0.iter().any(|b| b.row != q.0[0].row)) {
            flush(&mut rest, &mut out);
            out.push(Band::Table(cols, slabs[i..to].iter().map(|q| gather(&q.0).0).collect()));
            i = to;
            continue
        }
        rest.extend(&slabs[i].0);
        i += 1;
    }
    flush(&mut rest, &mut out);
    out
}
pub fn line_height(t: &Text) -> f64 { if t.pitch != 0.0 { t.pitch } else { t.rows[0].size * 1.15 } }
/// Word satır aralığını harfin üstüne ekler; satırın üst kenarı buna göre bulunur.
fn line_top(t: &Text) -> f64 { t.rows[0].base + t.rows[0].size * 0.22 - line_height(t) }
fn space(mut list: Vec<Text>, from: f64) -> Vec<Text> {
    let mut y = from;
    for (i, t) in list.iter_mut().enumerate() {
        let pic = t.pictured();
        let top = if pic { t.rows[0].top } else { line_top(t) };
        if i > 0 { t.before = (top - y).clamp(0.0, 200.0) }
        let e = &t.rows[t.rows.len() - 1];
        y = if pic { t.rows[0].bottom } else { e.base + e.size * 0.22 };
    }
    list
}
