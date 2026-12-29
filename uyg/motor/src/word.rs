//! Sayfa düzenini Word belgesi olarak yazar (ECMA-376).
use crate::akis::{Cell, Grid, Item, Pic, Row, Run, Seg, Sheet, Side, Text, line_height, said};
use crate::aktar::{File, REL, XML, emu, esc, link, pic, rels, s, tw, types, zip};
use crate::duzen::{len16, trim};
use regex::Regex;
use std::collections::HashSet;
use std::fmt::Write;
use std::sync::LazyLock;
use unicode_general_category::{GeneralCategory as Gc, get_general_category};

const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"";
macro_rules! re { ($n:ident, $s:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); } }
fn word_char(c: char) -> bool { c.is_ascii_digit() || matches!(get_general_category(c), Gc::LowercaseLetter | Gc::UppercaseLetter | Gc::TitlecaseLetter | Gc::ModifierLetter | Gc::OtherLetter) }
fn roman(s: &str) -> i64 {
    let v: Vec<i64> = s.to_lowercase().chars().map(|c| match c { 'i' => 1, 'v' => 5, 'x' => 10, 'l' => 50, 'c' => 100, 'd' => 500, _ => 1000 }).collect();
    v.iter().enumerate().map(|(i, n)| if n < v.get(i + 1).unwrap_or(&0) { -n } else { *n }).sum()
}
#[derive(Clone, Copy, PartialEq)]
enum Bicim { Decimal, Lower, Upper }
/// Üst ya da altbilgideki sayfa numarası. `at`: satırdaki yeri (harf).
#[derive(Clone, Copy)]
struct Number { value: i64, format: Bicim, at: usize, row: usize }
fn line(r: &Row) -> String { r.segs.iter().map(|s| said(&s.runs)).collect::<Vec<_>>().join("\t") }
fn strip_of(s: &Sheet, foot: bool) -> &Vec<Row> { if foot { &s.foot } else { &s.head } }
/// Üst ya da altbilgide, komşu sayfada bir artan ya da eksilen sayı.
fn page_number(sheets: &[Sheet], i: usize, foot: bool) -> Option<Number> {
    let tokens = |s: Option<&Sheet>, row: usize| -> Vec<Number> {
        let Some(r) = s.and_then(|s| strip_of(s, foot).get(row)) else { return vec![] };
        let t: Vec<char> = line(r).chars().collect();
        let (mut out, mut k) = (vec![], 0);
        while k < t.len() {
            if !word_char(t[k]) { k += 1; continue }
            let at = k;
            while k < t.len() && word_char(t[k]) { k += 1 }
            let w: String = t[at..k].iter().collect();
            let format = if w.len() <= 4 && w.bytes().all(|c| c.is_ascii_digit()) { Bicim::Decimal } else if w.len() <= 8 && w.chars().all(|c| "ivxlcdm".contains(c)) { Bicim::Lower } else if w.len() <= 8 && w.chars().all(|c| "IVXLCDM".contains(c)) { Bicim::Upper } else { continue };
            out.push(Number { value: if format == Bicim::Decimal { w.parse().unwrap_or(0) } else { roman(&w) }, format, at, row });
        }
        out
    };
    for r in 0..strip_of(&sheets[i], foot).len() {
        let own = tokens(Some(&sheets[i]), r);
        for (k, t) in own.iter().enumerate() {
            let near = |d: i64| i.checked_add_signed(d as isize).and_then(|j| tokens(sheets.get(j), r).get(k).copied()).is_some_and(|o| o.format == t.format && o.value - t.value == d);
            if near(1) || near(-1) || own.len() == 1 && len16(trim(&line(&strip_of(&sheets[i], foot)[r]))) < 9 { return Some(*t) }
        }
    }
    None
}
struct Section { from: usize, to: usize, number: Option<Number>, foot: bool, restart: bool }
fn sections(sheets: &[Sheet]) -> Vec<Section> {
    re!(DIGITS, "[0-9]+");
    re!(PLAIN, r"(?i)^[#ivxlcdm\s–—-]*$");
    let shapes: Vec<String> = sheets.iter().map(|s| s.head.iter().chain(&s.foot).map(|r| trim(&DIGITS.replace_all(&line(r), "#")).to_string()).filter(|t| !PLAIN.is_match(t)).collect::<Vec<_>>().join("|")).collect();
    let mut out: Vec<Section> = vec![];
    for (i, s) in sheets.iter().enumerate() {
        let foot = page_number(sheets, i, true);
        let n = foot.or_else(|| page_number(sheets, i, false));
        let lasts = i + 1 < sheets.len() && shapes[i + 1] == shapes[i];
        match out.last_mut() {
            Some(l) if { let p = &sheets[i - 1]; (p.width - s.width).abs() < 2.0 && (p.height - s.height).abs() < 2.0 && match (&n, &l.number) { (None, None) => true, (Some(n), Some(o)) => n.format == o.format && n.value - i as i64 == o.value - l.from as i64, _ => false } && (shapes[i] == shapes[l.from] || !lasts) } => l.to = i,
            _ => out.push(Section { from: i, to: i, number: n, foot: foot.is_some(), restart: n.is_some_and(|n| n.value != i as i64 + 1) })
        }
    }
    out
}
/// Sayfa sonunda yarım kalan paragrafı sonraki sayfadaki devamıyla birleştirir.
fn mend(sheets: &mut [Sheet], starts: &HashSet<usize>) {
    for i in (1..sheets.len()).rev() {
        let (left, now) = sheets.split_at_mut(i);
        let (p, s) = (&mut left[i - 1], &mut now[0]);
        let (Some(Item::Text(a)), Some(Item::Text(b))) = (p.items.last_mut(), s.items.first()) else { continue };
        let odd = |t: &Text| t.segs.is_some() || t.leader.is_some() || matches!(t.align, Side::Center | Side::Right);
        if starts.contains(&i) || odd(a) || odd(b) { continue }
        let (end, go) = (&a.rows[a.rows.len() - 1], &b.rows[0]);
        let full = end.right + go.segs[0].lead + go.size * 0.22 >= p.right - 1.0;
        let bold = |t: &Text| t.runs.iter().all(|r| r.bold);
        if !full || end.rtl != go.rtl || b.first > 3.0 || (b.left - a.left).abs() > 3.0 || (end.size - go.size).abs() >= 1.0 || bold(a) != bold(b) { continue }
        let Item::Text(b) = s.items.remove(0) else { continue };
        let last = a.runs.last_mut().unwrap();
        if !last.text.ends_with(['-', '–', '/']) { last.text.push(' ') }
        if b.rows.len() > 1 || a.rows.len() > 1 { a.align = if a.align == Side::Both || b.align == Side::Both { Side::Both } else { a.align } }
        a.runs.extend(b.runs); a.rows.extend(b.rows);
        if a.pitch == 0.0 { a.pitch = b.pitch }
        a.after = b.after; a.joined = true;
        if s.items.is_empty() { s.merged = true }
    }
}
/// Başlıklar: gövdeden büyük ya da bütünüyle kalın ve numaralı kısa satırlar.
fn headings(sheets: &mut [Sheet]) {
    re!(NUMBERED, r"^(?:([0-9]+(?:\.[0-9]+)*)|([IVX]+)|([A-ZÇĞİÖŞÜ]))[.)]?\s");
    let count = sheets.len();
    let mut weight: Vec<(f64, usize)> = vec![];
    for t in sheets.iter().flat_map(|s| s.items.iter().filter_map(Item::text)) { let (k, n) = (t.rows[0].size, len16(&said(&t.runs))); match weight.iter_mut().find(|w| w.0 == k) { Some(w) => w.1 += n, None => weight.push((k, n)) } }
    let body = weight.iter().rev().max_by_key(|w| w.1).map_or(11.0, |w| w.0);
    let mut kinds: Vec<String> = vec![];
    for t in sheets.iter_mut().flat_map(|s| s.items.iter_mut().filter_map(Item::text_mut)) {
        let s = said(&t.runs);
        let s = trim(&s);
        if s.is_empty() || len16(s) > 140 || t.leader.is_some() || t.segs.is_some() || t.page == 0 && count > 5 { continue }
        let ratio = t.rows[0].size / body;
        if ratio >= 1.18 { t.level = if ratio >= 1.7 { 1 } else if ratio >= 1.35 { 2 } else { 3 }; continue }
        if !t.runs.iter().all(|r| r.bold || trim(&r.text).is_empty()) || s.ends_with(['.', ',', ';', ':']) || ratio < 0.95 { continue }
        let Some(m) = NUMBERED.captures(s) else { if s == s.replace('i', "İ").to_uppercase() && len16(s) < 60 && t.align == Side::Center { t.level = 1 } continue };
        let kind = if m.get(2).is_some() { "R".into() } else if m.get(3).is_some() { "A".into() } else { format!("1{}", ".".repeat(m[1].matches('.').count())) };
        let k = kinds.iter().position(|x| *x == kind).unwrap_or_else(|| { kinds.push(kind); kinds.len() - 1 });
        t.level = (k + 1).min(6);
    }
}
/// Yazının baştan sayfa sonuna kadar dolmadığı, bilerek yeni sayfaya geçilen yerler. Ötekilerde yazı kendiliğinden akar.
fn breaks(sheets: &mut [Sheet], starts: &HashSet<usize>) -> HashSet<usize> {
    let mut out = HashSet::new();
    let high = |x: Option<&Item>| match x { None => 0.0, Some(Item::Grid(g)) => g.heights.iter().take(2).sum(), Some(Item::Text(t)) => if t.pictured() { t.rows[0].bottom - t.rows[0].top } else { t.rows.len().min(2) as f64 * line_height(t) } };
    type Kind = (usize, u8, bool, bool);
    let kind = |t: &Text| -> Kind { (t.level, t.align as u8, t.first > 3.0, t.segs.is_some()) };
    let mut gaps: std::collections::HashMap<Kind, Vec<f64>> = Default::default();
    for t in sheets.iter().flat_map(|s| s.items.iter().filter_map(Item::text)) { if !t.start { gaps.entry(kind(t)).or_default().push(t.before) } }
    for l in gaps.values_mut() { l.sort_by(|a, b| a.partial_cmp(b).unwrap()) }
    for i in 1..sheets.len() {
        if starts.contains(&i) { continue }
        let (p, s) = (&sheets[i - 1], &sheets[i]);
        if !s.back.is_empty() || !p.back.is_empty() { out.insert(i); continue }
        if s.merged || p.merged { continue }
        let last = p.items.last();
        if last.and_then(Item::text).is_some_and(|t| t.joined) { continue }
        let floor = sheets.iter().filter(|q| (q.height - s.height).abs() < 2.0 && (q.width - s.width).abs() < 2.0).map(|q| q.low).fold(f64::NEG_INFINITY, f64::max);
        let x = s.items.first();
        let t = x.and_then(Item::text);
        // Başlık ve şekil, ardından gelenle birlikte taşınır.
        let with = t.filter(|t| t.level > 0 || t.tie).map_or(0.0, |_| high(s.items.get(1)) + if s.items.get(1).and_then(Item::text).is_some_and(|t| t.level > 0) { high(s.items.get(2)) } else { 0.0 } + 14.0);
        let need = high(x) + with;
        // Yeni bölüm başlığı sayfa başındaysa orada kalır.
        let chapter = t.is_some_and(|t| t.level == 1 || t.before > 24.0);
        // Boş kalan yer büyükse sayfa numaraları kaymasın diye orada da yeni sayfaya geçilir.
        if x.is_none() || last.is_none() || chapter || floor - p.low > (need + 24.0).min(s.height * 0.12) { out.insert(i); continue }
        if let Some(Item::Text(t)) = sheets[i].items.first_mut() && let Some(g) = gaps.get(&kind(t)) { t.before = g[g.len() >> 1] }
    }
    out
}

fn run(r: &Run, base: bool) -> String {
    // Word harf harf yön aramaz: sağdan sola parça ayrı yazılır ve öyle işaretlenir.
    if !r.text.chars().any(crate::yon::rtl) { return piece(r, false) }
    crate::yon::runs(&r.text, base).into_iter().map(|(rtl, text)| piece(&Run { text, ..r.clone() }, rtl)).collect()
}
fn piece(r: &Run, rtl: bool) -> String {
    let f = esc(&r.font);
    let cs = |s: &'static str| if rtl { s } else { "" };
    let size = crate::belge::round(r.size * 2.0).max(2.0);
    let props = format!("<w:rPr><w:rFonts w:ascii=\"{f}\" w:hAnsi=\"{f}\" w:eastAsia=\"{f}\" w:cs=\"{f}\"/>{}{}{}{}{}<w:sz w:val=\"{size}\"/>{}{}{}{}</w:rPr>", if r.bold { "<w:b/>" } else { "" }, if r.bold { cs("<w:bCs/>") } else { "" }, if r.italic { "<w:i/>" } else { "" }, if r.italic { cs("<w:iCs/>") } else { "" }, if &*r.color != "000000" { format!("<w:color w:val=\"{}\"/>", r.color) } else { String::new() }, if rtl { format!("<w:szCs w:val=\"{size}\"/>") } else { String::new() }, if r.under { "<w:u w:val=\"single\"/>" } else { "" }, match r.rise { 0 => "", 1 => "<w:vertAlign w:val=\"superscript\"/>", _ => "<w:vertAlign w:val=\"subscript\"/>" }, cs("<w:rtl/>"));
    let mut o = String::new();
    for (i, t) in r.text.split('\t').enumerate() {
        if i > 0 { let _ = write!(o, "<w:r>{props}<w:tab/></w:r>"); }
        if !t.is_empty() { let _ = write!(o, "<w:r>{props}<w:t xml:space=\"preserve\">{}</w:t></w:r>", esc(t)); }
    }
    o
}
fn runs(l: &[Run], base: bool) -> String { l.iter().map(|r| run(r, base)).collect() }
const TAB: &str = "<w:r><w:tab/></w:r>";
const BREAK: &str = "<w:pageBreakBefore/>";
/// Görünmeyecek kadar alçak satır.
fn tiny(extra: &str, before: f64, high: f64, inner: &str) -> String {
    let (first, last) = if extra.starts_with("<w:page") { (extra, "") } else { ("", extra) };
    format!("<w:p><w:pPr>{first}<w:spacing w:before=\"{}\" w:after=\"0\" w:line=\"{}\" w:lineRule=\"exact\"/>{last}</w:pPr>{inner}</w:p>", tw(before), tw(high))
}
#[derive(Default)]
struct Yazar { media: Vec<Pic>, parts: Vec<(String, &'static str, String)> }
impl Yazar {
    fn image(&mut self, p: &Pic, most: f64) -> String {
        self.media.push(p.clone());
        let k = (most / p.r.w).min(1.0);
        let (w, h, id) = (emu(p.r.w * k), emu(p.r.h * k), self.media.len());
        format!("<w:r><w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"><wp:extent cx=\"{w}\" cy=\"{h}\"/><wp:docPr id=\"{id}\" name=\"Resim {id}\"/><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">{}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>", pic(id, &format!("i{id}"), w, h))
    }
    /// Yazının arkasında, sayfaya göre yerleşen resim.
    fn behind(&mut self, p: &Pic) -> String {
        self.media.push(p.clone());
        let (w, h, id) = (emu(p.r.w), emu(p.r.h), self.media.len());
        format!("<w:r><w:drawing><wp:anchor distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\" simplePos=\"0\" relativeHeight=\"{id}\" behindDoc=\"1\" locked=\"0\" layoutInCell=\"1\" allowOverlap=\"1\"><wp:simplePos x=\"0\" y=\"0\"/><wp:positionH relativeFrom=\"page\"><wp:posOffset>{}</wp:posOffset></wp:positionH><wp:positionV relativeFrom=\"page\"><wp:posOffset>{}</wp:posOffset></wp:positionV><wp:extent cx=\"{w}\" cy=\"{h}\"/><wp:wrapNone/><wp:docPr id=\"{id}\" name=\"Zemin {id}\"/><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">{}</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>", emu(p.r.x), emu(p.r.y), pic(id, &format!("i{id}"), w, h))
    }
    fn pieces(&mut self, segs: &[Seg], room: f64, base: bool) -> String { segs.iter().map(|s| match &s.pic { Some(p) => self.image(p, room), None => runs(&s.runs, base) }).collect::<Vec<_>>().join(TAB) }
    /// `room`: yazının sığdığı genişlik.
    fn text(&mut self, t: &Text, room: f64, first: bool, section: &str) -> String {
        let size = t.rows[0].size;
        let line = if t.pitch != 0.0 && !t.pictured() { format!("w:line=\"{}\" w:lineRule=\"{}\"", tw(t.pitch), if t.pitch >= size * 1.12 { "atLeast" } else { "exact" }) } else { "w:line=\"240\" w:lineRule=\"auto\"".into() };
        let ends = t.segs.as_ref().is_some_and(|s| { let l = &s[s.len() - 1]; s.len() > 1 && l.pic.is_none() && room - (l.right - t.rows[0].x + t.left) < 3.0 });
        let far = tw(room);
        let tabs: String = if t.leader.is_some() { format!("<w:tab w:val=\"right\" w:leader=\"dot\" w:pos=\"{far}\"/>") } else { let l = t.tabs.as_deref().unwrap_or_default(); l.iter().enumerate().map(|(i, x)| if ends && i == l.len() - 1 { format!("<w:tab w:val=\"right\" w:pos=\"{far}\"/>") } else { format!("<w:tab w:val=\"left\" w:pos=\"{}\"/>", tw(x.max(1.0))) }).collect() };
        let (left, start) = (tw(t.left.min(room * 0.85)), tw(t.first));
        let mut o = "<w:p><w:pPr>".to_string();
        if t.level > 0 { let _ = write!(o, "<w:pStyle w:val=\"Heading{}\"/>", t.level); }
        if t.tie { o += "<w:keepNext/>" }
        if first { o += BREAK }
        if let Some(f) = &t.fill { let _ = write!(o, "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{f}\"/>"); }
        if !tabs.is_empty() { let _ = write!(o, "<w:tabs>{tabs}</w:tabs>"); }
        if t.rows[0].rtl { o += "<w:bidi/>" }
        let _ = write!(o, "<w:spacing w:before=\"{}\" w:after=\"{}\" {line}/>", tw(t.before), tw(t.after));
        if left != 0 || start != 0 || t.right.abs() > 1.0 {
            let _ = write!(o, "<w:ind w:left=\"{left}\"");
            if t.right.abs() > 1.0 { let _ = write!(o, " w:right=\"{}\"", tw(t.right.min(room * 0.6))); }
            if start > 0 { let _ = write!(o, " w:firstLine=\"{start}\""); } else if start < 0 { let _ = write!(o, " w:hanging=\"{}\"", (-start).min(left)); }
            o += "/>";
        }
        match t.align { Side::Left => {} a => { let _ = write!(o, "<w:jc w:val=\"{}\"/>", match a { Side::Center => "center", Side::Right => "right", _ => "both" }); } }
        o += section; o += "</w:pPr>";
        match &t.segs { Some(s) => o += &self.pieces(s, room, t.rows[0].rtl), None => { o += &runs(&t.runs, t.rows[0].rtl); if let Some(l) = &t.leader { o += TAB; o += &runs(l, t.rows[0].rtl) } } }
        o + "</w:p>"
    }
    fn table(&mut self, g: &Grid) -> String {
        let w: Vec<i64> = g.widths.iter().map(|x| tw(*x)).collect();
        let sum = |a: usize, n: usize| w[a..(a + n).min(w.len())].iter().sum::<i64>();
        let color = g.color.as_deref().unwrap_or("auto");
        let side = |name: &str, on: bool| if on { format!("<w:{name} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"{color}\"/>") } else { format!("<w:{name} w:val=\"nil\"/>") };
        let mut rows = String::new();
        for (r, h) in g.heights.iter().enumerate() {
            rows += "<w:tr>";
            if !(g.loose || *h > 300.0) { let _ = write!(rows, "<w:trPr><w:cantSplit/><w:trHeight w:val=\"{}\" w:hRule=\"atLeast\"/></w:trPr>", tw(*h)); }
            let mut c = 0;
            while c < w.len() {
                let Some(q) = g.cells.iter().find(|q| r >= q.row && r < q.row + q.rows && c >= q.col && c < q.col + q.cols) else { let _ = write!(rows, "<w:tc><w:tcPr><w:tcW w:w=\"{}\" w:type=\"dxa\"/></w:tcPr><w:p/></w:tc>", w[c]); c += 1; continue };
                rows += &self.cell(g, q, r, sum(q.col, q.cols), &side);
                c = q.col + q.cols;
            }
            rows += "</w:tr>";
        }
        format!("<w:tbl><w:tblPr><w:tblW w:w=\"{}\" w:type=\"dxa\"/><w:tblInd w:w=\"{}\" w:type=\"dxa\"/><w:tblLayout w:type=\"fixed\"/><w:tblCellMar><w:top w:w=\"0\" w:type=\"dxa\"/><w:left w:w=\"{2}\" w:type=\"dxa\"/><w:bottom w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"{2}\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr><w:tblGrid>{3}</w:tblGrid>{rows}</w:tbl>", sum(0, w.len()), tw(g.x), tw(g.pad), w.iter().map(|x| format!("<w:gridCol w:w=\"{x}\"/>")).collect::<String>())
    }
    fn cell(&mut self, g: &Grid, q: &Cell, r: usize, width: i64, side: &dyn Fn(&str, bool) -> String) -> String {
        let top = q.row == r;
        let [pad_l, pad_r] = q.inset.unwrap_or([g.pad; 2]);
        let room = width as f64 / 20.0 - pad_l - pad_r;
        let tight = if top { q.text.iter().filter_map(Item::text).filter(|t| t.rows.len() == 1).map(|t| t.rows[0].right - t.rows[0].x + t.left + 1.0 - room).fold(0.0, f64::max) } else { 0.0 };
        let mut body = String::new();
        if top { for (k, t) in q.text.iter().enumerate() { match t {
            Item::Text(t) => body += &self.text(t, room, false, ""),
            Item::Grid(t) => { if t.before > 0.5 || k > 0 && q.text[k - 1].text().is_none() { body += &tiny("", (t.before - 1.0).max(0.0), 1.0, "") } body += &self.table(t); if k == q.text.len() - 1 { body += &tiny("", 0.0, 1.0, "") } }
        } } }
        if body.is_empty() { body = "<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"0\"/><w:rPr><w:sz w:val=\"8\"/></w:rPr></w:pPr></w:p>".into() }
        let mut o = format!("<w:tc><w:tcPr><w:tcW w:w=\"{width}\" w:type=\"dxa\"/>");
        if q.cols > 1 { let _ = write!(o, "<w:gridSpan w:val=\"{}\"/>", q.cols); }
        if q.rows > 1 { let _ = write!(o, "<w:vMerge{}/>", if top { " w:val=\"restart\"" } else { "" }); }
        let _ = write!(o, "<w:tcBorders>{}{}{}{}</w:tcBorders>", side("top", q.sides[0] && top), side("left", q.sides[3]), side("bottom", q.sides[2] && r == q.row + q.rows - 1), side("right", q.sides[1]));
        if let Some(f) = &q.fill { let _ = write!(o, "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{f}\"/>"); }
        if tight > 0.0 || q.inset.is_some() { let _ = write!(o, "<w:tcMar><w:left w:w=\"{}\" w:type=\"dxa\"/><w:right w:w=\"{}\" w:type=\"dxa\"/></w:tcMar>", tw(pad_l), tw((pad_r - tight).max(0.0))); }
        let _ = write!(o, "<w:vAlign w:val=\"{}\"/></w:tcPr>{body}</w:tc>", q.valign);
        o
    }
    fn section(&mut self, sheets: &[Sheet], cuts: &[Section], i: usize, hard: &HashSet<usize>) -> String {
        let c = &cuts[i];
        let s = &sheets[c.from];
        let own = &sheets[c.from..=c.to];
        let mut refs = String::new();
        for foot in [false, true] {
            let (kind, tag) = if foot { ("footer", "ftr") } else { ("header", "hdr") };
            let xml = strip(sheets, c, foot);
            if xml.is_empty() && !cuts[..i].iter().any(|q| !strip_of(&sheets[q.from], foot).is_empty()) { continue }
            let name = format!("{kind}{}", self.parts.len() + 1);
            let _ = write!(refs, "<w:{kind}Reference w:type=\"default\" r:id=\"{name}\"/>");
            self.parts.push((name, kind, format!("{XML}<w:{tag} {}>{}</w:{tag}>", ns(), if xml.is_empty() { "<w:p/>" } else { &xml })));
        }
        let foot = own.iter().flat_map(|q| q.foot.iter().map(|r| q.height - r.bottom)).fold(36.0, f64::min);
        let head = own.iter().flat_map(|q| q.head.iter().map(|r| r.top)).fold(36.0, f64::min);
        // Tek sayfalık belge, Word'ün küçük ölçü farkları yüzünden ikinci sayfaya taşmasın.
        let free = s.height - own.iter().map(|q| q.low).fold(f64::NEG_INFINITY, f64::max) - 7.0;
        let fixed = (1..own.len()).all(|k| hard.contains(&(c.from + k)));
        let bottom = own.iter().flat_map(|q| q.foot.iter().map(|r| q.height - r.top + 3.0)).fold(if fixed { (free * 0.6).min(20.0) } else { free }.max(12.0), f64::max);
        let number = c.number.map_or(String::new(), |n| format!("<w:pgNumType w:fmt=\"{}\"{}/>", match n.format { Bicim::Decimal => "decimal", Bicim::Lower => "lowerRoman", Bicim::Upper => "upperRoman" }, if c.restart { format!(" w:start=\"{}\"", n.value) } else { String::new() }));
        format!("<w:sectPr>{refs}<w:type w:val=\"nextPage\"/><w:pgSz w:w=\"{}\" w:h=\"{}\"{}/><w:pgMar w:top=\"{}\" w:right=\"{}\" w:bottom=\"{}\" w:left=\"{}\" w:header=\"{}\" w:footer=\"{}\" w:gutter=\"0\"/>{number}</w:sectPr>", tw(s.width), tw(s.height), if s.width > s.height { " w:orient=\"landscape\"" } else { "" }, tw(s.top), tw((s.width - s.right - 0.5).max(0.0)), tw(bottom), tw(s.left), tw(head.max(0.0)), tw(foot.max(0.0)))
    }
}
fn ns() -> String { format!("{W} xmlns:r=\"{REL}\" xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"") }
/// Üst ya da altbilgi satırları; sayfa numarası alan olarak yazılır.
fn strip(sheets: &[Sheet], c: &Section, foot: bool) -> String {
    let s = &sheets[c.from];
    let room = s.right - s.left;
    let mid_of = (s.left + s.right) / 2.0;
    strip_of(s, foot).iter().enumerate().map(|(i, r)| {
        let list: Vec<Run> = r.segs.iter().enumerate().flat_map(|(k, q)| (k > 0).then(|| Run { text: "\t".into(), ..q.runs[0].clone() }).into_iter().chain(q.runs.iter().cloned())).collect();
        let mid = r.segs.len() == 1 && ((r.x + r.right) / 2.0 - mid_of).abs() < 12.0;
        let end = !mid && r.segs.len() == 1 && s.right - r.right < 6.0;
        let mut body = String::new();
        match c.number.filter(|n| c.foot == foot && n.row == i) {
            Some(n) => {
                let mut at = 0;
                for q in &list {
                    let t: Vec<char> = q.text.chars().collect();
                    if n.at >= at && n.at < at + t.len() {
                        let k = n.at - at;
                        let len = t[k..].iter().take_while(|c| word_char(**c)).count();
                        let part = |v: &[char]| run(&Run { text: v.iter().collect(), ..q.clone() }, false);
                        let _ = write!(body, "{}<w:fldSimple w:instr=\" PAGE \">{}</w:fldSimple>{}", part(&t[..k]), part(&t[k..k + len]), part(&t[k + len..]));
                    } else { body += &run(q, false) }
                    at += t.len();
                }
            }
            None => body = runs(&list, false)
        }
        let rest = &r.segs[1..];
        let tabs: String = rest.iter().enumerate().map(|(k, q)| if k == rest.len() - 1 && q.right > mid_of { format!("<w:tab w:val=\"right\" w:pos=\"{}\"/>", tw(room.min(q.right - s.left))) } else { format!("<w:tab w:val=\"left\" w:pos=\"{}\"/>", tw((q.x - s.left).max(1.0))) }).collect();
        format!("<w:p><w:pPr>{}<w:spacing w:before=\"0\" w:after=\"0\"/>{}</w:pPr>{body}</w:p>", if tabs.is_empty() { String::new() } else { format!("<w:tabs>{tabs}</w:tabs>") }, if mid || end { format!("<w:jc w:val=\"{}\"/>", if mid { "center" } else { "right" }) } else if r.x - s.left > 3.0 { format!("<w:ind w:left=\"{}\"/>", tw(r.x - s.left)) } else { String::new() })
    }).collect()
}
pub fn docx(mut sheets: Vec<Sheet>) -> Vec<u8> {
    let cuts = sections(&sheets);
    let starts: HashSet<usize> = cuts.iter().map(|c| c.from).collect();
    mend(&mut sheets, &starts);
    headings(&mut sheets);
    // Şeklin altındaki ya da tablonun üstündeki açıklama ondan ayrılmasın.
    for s in &mut sheets { for k in 0..s.items.len().saturating_sub(1) {
        let (a, b) = s.items.split_at_mut(k + 1);
        let Item::Text(x) = &mut a[k] else { continue };
        if match &b[0] { Item::Text(n) => x.pictured() && (n.align == Side::Center || n.segs.is_some()), Item::Grid(_) => !x.pictured() && x.rows.len() < 4 } { x.tie = true }
    } }
    let hard = breaks(&mut sheets, &starts);
    let mut y = Yazar::default();
    let mut body = String::new();
    for (n, c) in cuts.iter().enumerate() {
        let sect = y.section(&sheets, &cuts, n, &hard);
        let last = n == cuts.len() - 1;
        let close = if last { "" } else { &sect[..] };
        for i in c.from..=c.to {
            let empty = i > c.from && sheets[i - 1].items.is_empty();
            let s = &mut sheets[i];
            let room = s.right - s.left;
            if s.items.is_empty() && !s.merged && s.back.is_empty() && empty { body += &tiny(BREAK, 0.0, 1.0, ""); continue }
            if !s.back.is_empty() { let inner: String = s.back.iter().map(|b| y.behind(b)).collect(); body += &tiny(if hard.contains(&i) { BREAK } else { "" }, 0.0, 1.0, &inner) }
            let count = s.items.len();
            let mut texted = true;
            for (k, x) in s.items.iter_mut().enumerate() {
                let fresh = k == 0 && hard.contains(&i) && s.back.is_empty();
                let end = i == c.to && k == count - 1;
                match x {
                    // Word yeni sayfanın başındaki aralığı atar; boşluk ayrı satırla korunur.
                    Item::Text(t) => { let gap = fresh && t.before > 6.0; if gap { body += &tiny(BREAK, 0.0, t.before, ""); t.before = 0.0 } body += &y.text(t, room, fresh && !gap, if end { close } else { "" }); texted = true }
                    // Tablolar birleşmesin ve sayfa başında ya da bölüm sonunda yer bulsun diye araya görünmez bir satır girer.
                    Item::Grid(g) => { if fresh || g.before > 0.5 || !texted || k == 0 { body += &tiny(if fresh { BREAK } else { "" }, (g.before - 1.0).max(0.0), 1.0, "") } body += &y.table(g); if end { body += &tiny(close, 0.0, 1.0, "") } texted = false }
                }
            }
            if i == c.to && count == 0 && !close.is_empty() { body += &tiny(close, 0.0, 1.0, "") }
        }
        if last { body += &sect }
    }
    let turkish = body.contains(['ğ', 'ı', 'ş', 'İ']);
    let mut fonts: Vec<(&str, usize)> = vec![];
    for r in sheets.iter().flat_map(|s| s.items.iter().filter_map(Item::text)).flat_map(|t| &t.runs) { let n = len16(&r.text); match fonts.iter_mut().find(|f| *f.0 == *r.font) { Some(f) => f.1 += n, None => fonts.push((&r.font, n)) } }
    let main = esc(fonts.iter().rev().max_by_key(|f| f.1).map_or("Arial", |f| if f.0.is_empty() { "Arial" } else { f.0 }));
    let styles = format!("{XML}<w:styles {W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"{main}\" w:hAnsi=\"{main}\" w:eastAsia=\"{main}\" w:cs=\"{main}\"/><w:sz w:val=\"22\"/><w:lang w:val=\"{}\"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>{}</w:styles>", if turkish { "tr-TR" } else { "en-US" }, (1..=6).map(|n| format!("<w:style w:type=\"paragraph\" w:styleId=\"Heading{n}\"><w:name w:val=\"heading {n}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:keepNext/><w:outlineLvl w:val=\"{}\"/></w:pPr></w:style>", n - 1)).collect::<String>());
    // Uyumluluk 15: belge "Uyumluluk Modu"nda açılmasın.
    let settings = format!("{XML}<w:settings {W}><w:compat><w:compatSetting w:name=\"compatibilityMode\" w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"15\"/></w:compat></w:settings>");
    let t = |a: &str, b: &str| (a.to_string(), format!("wordprocessingml.{b}"));
    let over: Vec<_> = [t("word/document.xml", "document.main"), t("word/styles.xml", "styles"), t("word/settings.xml", "settings")].into_iter().chain(y.parts.iter().map(|p| t(&format!("word/{}.xml", p.0), p.1))).collect();
    let links: Vec<_> = [link("s", "styles", "styles.xml"), link("t", "settings", "settings.xml")].into_iter().chain(y.parts.iter().map(|p| link(p.0.clone(), p.1, format!("{}.xml", p.0)))).chain(y.media.iter().enumerate().map(|(i, p)| link(format!("i{}", i + 1), "image", format!("media/i{}.{}", i + 1, p.kind)))).collect();
    let mut files: Vec<File> = vec![s("[Content_Types].xml", types(&over)), s("_rels/.rels", rels(&[link("r1", "officeDocument", "word/document.xml")])), s("word/document.xml", format!("{XML}<w:document {}><w:body>{body}</w:body></w:document>", ns())), s("word/styles.xml", styles), s("word/settings.xml", settings)];
    files.extend(y.parts.into_iter().map(|p| (format!("word/{}.xml", p.0), p.2.into_bytes())));
    files.push(s("word/_rels/document.xml.rels", rels(&links)));
    files.extend(y.media.into_iter().enumerate().map(|(i, p)| (format!("word/media/i{}.{}", i + 1, p.kind), p.data.to_vec())));
    zip(files)
}
