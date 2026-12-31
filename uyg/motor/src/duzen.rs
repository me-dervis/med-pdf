//! Sayfadaki harflerden paragraf, tablo ve resim çıkarır. Dışa aktarma biçimlerinin ortak girdisidir.
use crate::ara::blank;
use crate::belge::{Belge, R, Rect, View, round};
use crate::icerik::{FORM, IMAGE};
use crate::onar::mended;
use crate::pdfium::H;
use crate::yon;
use regex::Regex;
use serde::Serialize;
use std::ffi::{c_int, c_ulong};
use std::io::Write;
use std::sync::LazyLock;
use unicode_general_category::{GeneralCategory as Gc, get_general_category};

#[derive(Clone, PartialEq, Debug)]
pub struct Style { pub size: f64, pub bold: bool, pub italic: bool, pub color: String }
#[derive(Clone, Debug)]
pub struct Span { pub text: String, pub style: Style }
#[derive(Clone, Debug)]
pub struct Line { pub rect: Rect, pub spans: Vec<Span>, pub size: f64, /** Sağdan sola okunur. */ pub rtl: bool }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Align { Left, Center, Right }
#[derive(Clone, Debug)]
pub struct Para { pub rect: Rect, pub lines: Vec<Line>, pub spans: Vec<Span>, pub align: Align, pub level: u8 }
#[derive(Clone, Debug)]
pub struct Table { pub rect: Rect, pub rows: Vec<Vec<String>>, pub widths: Vec<f64>, /** İlk sütun sağdadır. */ pub rtl: bool }
#[derive(Clone, Debug)]
pub struct Picture { pub rect: Rect, pub png: Vec<u8>, pub pw: usize, pub ph: usize }
#[derive(Clone, Debug)]
pub enum Block { Para(Para), Table(Table), Image(Picture) }
impl Para { pub fn rtl(&self) -> bool { self.lines[0].rtl } }
impl Block { pub fn rect(&self) -> Rect { match self { Block::Para(p) => p.rect, Block::Table(t) => t.rect, Block::Image(i) => i.rect } } }
pub struct Layout { pub width: f64, pub height: f64, pub blocks: Vec<Block> }
/// Okuma sırasındaki bölüm.
#[derive(Serialize)]
pub struct ReadBlock { pub rect: Rect, pub text: String, pub level: u8, #[serde(skip_serializing_if = "Option::is_none")] pub rows: Option<Vec<Vec<String>>> }

struct Word { rect: Rect, style: Style, text: String }
fn same(a: &Style, b: &Style) -> bool { a.bold == b.bold && a.italic == b.italic && a.color == b.color && (a.size - b.size).abs() < 0.6 }
pub fn text_of(l: &[Span]) -> String { l.iter().map(|s| s.text.as_str()).collect() }
pub fn trim(s: &str) -> &str { s.trim_matches(blank) }
pub fn len16(s: &str) -> usize { s.encode_utf16().count() }
fn low(v: impl Iterator<Item = f64>) -> f64 { v.fold(f64::INFINITY, f64::min) }
fn high(v: impl Iterator<Item = f64>) -> f64 { v.fold(f64::NEG_INFINITY, f64::max) }

/// RGBA pikselleri PNG yapar.
pub fn png(width: usize, height: usize, rgba: &[u8]) -> Vec<u8> {
    let n = if rgba.chunks_exact(4).any(|p| p[3] != 255) { 4 } else { 3 };
    let mut raw = Vec::with_capacity((width * n + 1) * height);
    for row in rgba.chunks_exact(width * 4) { raw.push(0); for p in row.chunks_exact(4) { raw.extend(&p[..n]) } }
    let mut z = flate2::write::ZlibEncoder::new(vec![], flate2::Compression::default());
    let _ = z.write_all(&raw);
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |t: &[u8; 4], d: &[u8]| { out.extend((d.len() as u32).to_be_bytes()); let mut c = flate2::Crc::new(); c.update(t); c.update(d); out.extend(t); out.extend(d); out.extend(c.sum().to_be_bytes()) };
    let mut head = vec![];
    head.extend((width as u32).to_be_bytes()); head.extend((height as u32).to_be_bytes()); head.extend([8, if n == 4 { 6 } else { 2 }, 0, 0, 0]);
    chunk(b"IHDR", &head); chunk(b"IDAT", &z.finish().unwrap_or_default()); chunk(b"IEND", &[]);
    out
}
pub struct Pixels { pub width: usize, pub height: usize, pub data: Vec<u8> }
/// PDFium bitmap'ini RGBA'ya çevirir ve siler.
pub fn take_bitmap(d: &Belge, bmp: H) -> Option<Pixels> {
    if bmp.is_null() { return None }
    let m = d.m;
    unsafe {
        let [width, height, stride, format] = [(m.FPDFBitmap_GetWidth)(bmp), (m.FPDFBitmap_GetHeight)(bmp), (m.FPDFBitmap_GetStride)(bmp), (m.FPDFBitmap_GetFormat)(bmp)].map(|v| v.max(0) as usize);
        let out = (width > 0 && height > 0 && width * height <= 60_000_000).then(|| {
            let src = std::slice::from_raw_parts((m.FPDFBitmap_GetBuffer)(bmp), stride * height);
            let n = match format { 0 => 0, 1 => 1, 2 => 3, _ => 4 };
            let mut data = Vec::with_capacity(width * height * 4);
            for y in 0..height { for x in 0..width { let p = y * stride + x * n; let [b, g, r] = if n == 1 { [src[p]; 3] } else { [src[p], src[p + 1], src[p + 2]] }; data.extend([r, g, b, if format == 4 || format == 5 { src[p + 3] } else { 255 }]) } }
            Pixels { width, height, data }
        });
        (m.FPDFBitmap_Destroy)(bmp);
        out
    }
}
/// Sayfadaki resim nesneleri; form içindekiler de gezilir.
pub fn images(d: &Belge, page: H) -> Vec<H> {
    fn walk(d: &Belge, list: Vec<H>, depth: usize, out: &mut Vec<H>) {
        for o in list { match d.kind(o) { IMAGE => out.push(o), FORM if depth < 4 => walk(d, unsafe { (0..(d.m.FPDFFormObj_CountObjects)(o)).map(|k| (d.m.FPDFFormObj_GetObject)(o, k as c_ulong)).collect() }, depth + 1, out), _ => {} } }
    }
    let mut out = vec![];
    walk(d, d.objects(page), 0, &mut out);
    out
}
fn words(d: &Belge, index: usize) -> R<Vec<Word>> {
    let m = d.m;
    d.with_text(index, |page, tp| {
        let mut out: Vec<Word> = vec![];
        let mut open = false;
        let fix = mended(d, tp);
        let lines = yon::lines(d, page, tp);
        for (i, seat) in lines.order(unsafe { (m.FPDFText_CountChars)(tp) }) { unsafe {
            if let Some(h) = seat && h.gap { open = false }
            let Some(code) = (if let Some(h) = seat { Some(h.c as u32) } else if fix.contains(&i) { Some(0x69) } else { d.letter_code(tp, i) }) else { continue };
            if code <= 32 || code == 0xa0 { if code != 2 { open = false } else if open { out.last_mut().unwrap().text.push('-') } continue }
            let mut v = [0f32; 4];
            if (m.FPDFText_GetLooseCharBox)(tp, i, v.as_mut_ptr()) == 0 { continue }
            let r = seat.map_or_else(|| d.to_seen(page, v[0] as f64, v[1] as f64, v[2] as f64, v[3] as f64), |h| h.rect);
            let weight = (m.FPDFText_GetFontWeight)(tp, i);
            let mut c = [0u32; 4];
            let [cr, cg, cb, ca] = &mut c;
            (m.FPDFText_GetFillColor)(tp, i, cr, cg, cb, ca);
            let color = format!("{:02x}{:02x}{:02x}", c[0] & 255, c[1] & 255, c[2] & 255);
            let mut flags: c_int = c[0] as c_int;
            (m.FPDFText_GetFontInfo)(tp, i, std::ptr::null_mut(), 0, &mut flags);
            // Yazı boyu, metin nesnesinin dönüşümüyle çarpılınca sayfada görünen boydur.
            let mut k = [0f32; 6];
            let scale = if (m.FPDFText_GetMatrix)(tp, i, k.as_mut_ptr()) != 0 { (k[2] as f64).hypot(k[3] as f64) } else { 1.0 };
            let size = (m.FPDFText_GetFontSize)(tp, i) * scale;
            let size = round(if size > 0.5 && size < 2000.0 { size } else { r.h / 1.15 } * 2.0) / 2.0;
            let style = Style { size: if size == 0.0 { 10.0 } else { size }, bold: weight >= 600 || flags & 1 << 18 != 0, italic: flags & 64 != 0, color };
            let c = char::from_u32(code).unwrap_or('\u{fffd}');
            match out.last_mut() {
                Some(w) if open && (r.y - w.rect.y).abs() < w.rect.h * 0.5 && r.x - (w.rect.x + w.rect.w) < w.rect.h * 0.35 && r.x > w.rect.x - 1.0 && same(&w.style, &style) => {
                    let q = &mut w.rect;
                    let (right, bottom) = ((q.x + q.w).max(r.x + r.w), (q.y + q.h).max(r.y + r.h));
                    q.y = q.y.min(r.y); q.w = right - q.x; q.h = bottom - q.y;
                    w.text.push(c);
                }
                _ => { out.push(Word { rect: r, style, text: c.into() }); open = true }
            }
        } }
        Ok(out)
    })
}
/// Aynı satırda, arada sütun boşluğu olmadan süren sözcükler.
fn to_lines(list: &[Word]) -> Vec<Line> {
    let mut out: Vec<Line> = vec![];
    for (i, w) in list.iter().enumerate() {
        let (r, new) = (w.rect, Span { text: w.text.clone(), style: w.style.clone() });
        if i > 0 && let Some(l) = out.last_mut() {
            let b = list[i - 1].rect;
            let gap = r.x - (b.x + b.w);
            if (r.y + r.h / 2.0 - b.y - b.h / 2.0).abs() < r.h.max(b.h) * 0.45 && gap > -r.h * 0.4 && gap < r.h.max(b.h) * 1.1 {
                let s = l.spans.last_mut().unwrap();
                if gap > r.h * 0.1 { s.text.push(' ') }
                if same(&s.style, &w.style) { s.text += &w.text } else { l.spans.push(new) }
                let q = &mut l.rect;
                let y = q.y.min(r.y);
                q.h = (q.y + q.h).max(r.y + r.h) - y; q.y = y; q.w = (q.x + q.w).max(r.x + r.w) - q.x;
                l.size = l.size.max(w.style.size);
                continue
            }
        }
        out.push(Line { rect: r, size: w.style.size, spans: vec![new], rtl: false });
    }
    let page = (low(out.iter().map(|l| l.rect.x)), high(out.iter().map(|l| l.rect.x + l.rect.w)));
    for l in out.iter_mut().filter(|l| l.spans.iter().any(|s| s.text.chars().any(yon::rtl))) {
        let seen: Vec<(usize, char)> = l.spans.iter().enumerate().flat_map(|(i, s)| s.text.chars().map(move |c| (i, c))).collect();
        let (rtl, said) = yon::read(&seen, |t| t.1, (l.rect.x, l.rect.x + l.rect.w), page);
        let mut spans: Vec<Span> = vec![];
        for ((i, _), c) in said { let style = &l.spans[i].style; match spans.last_mut() { Some(s) if same(&s.style, style) => s.text.push(c), _ => spans.push(Span { text: c.into(), style: style.clone() }) } }
        (l.spans, l.rtl) = (spans, rtl);
    }
    out
}
/// Sağdan sola satırlar çoğunlukta mı.
fn mostly_rtl<'a>(l: impl Iterator<Item = &'a Line>) -> bool { l.map(|l| if l.rtl { 1 } else if text_of(&l.spans).chars().any(char::is_alphabetic) { -1 } else { 0 }).sum::<i32>() > 0 }
enum Item { Line(Line), Table(Table) }
/// Yan yana duran parçalar tablo satırıdır; alt alta en az iki satır varsa tablo sayılır.
fn to_tables(lines: Vec<Line>) -> Vec<Item> {
    let mut rows: Vec<Vec<Line>> = vec![];
    for l in lines {
        let beside = rows.last().and_then(|r| r.last()).is_some_and(|p| { let (l, p) = (l.rect, p.rect); (l.y + l.h / 2.0 - p.y - p.h / 2.0).abs() < l.h.max(p.h) * 0.5 && l.x > p.x + p.w });
        if beside { rows.last_mut().unwrap().push(l) } else { rows.push(vec![l]) }
    }
    let mut out: Vec<Item> = vec![];
    let mut i = 0;
    while i < rows.len() {
        let (mut j, mut wide) = (i, 0);
        while j < rows.len() {
            let one = rows[j][0].rect;
            if j > i { let up = rows[j - 1][0].rect.y; if !(one.y - up < (one.h * 4.0).max(60.0) && one.y > up) { break } }
            if rows[j].len() >= 2 { wide += 1; j += 1; continue }
            // Hücrede alt satıra taşan yazı: ardından tablo sürüyorsa ya da bir sütunla hizalıysa tabloya aittir.
            if j > i && one.y - rows[j - 1][0].rect.y < one.h * 1.6 && rows[i..j].iter().any(|r| r.len() > 1 && r[1..].iter().any(|c| (c.rect.x - one.x).abs() < 3.0)) { j += 1; continue }
            break
        }
        let part = &rows[i..j.max(i)];
        let most = part.iter().map(Vec::len).max().unwrap_or(0);
        let mut cols: Vec<(f64, f64)> = vec![];
        if wide >= 2 {
            let mut full: Vec<Rect> = part.iter().filter(|r| r.len() == most).flatten().map(|l| l.rect).collect();
            full.sort_by(|a, b| a.x.total_cmp(&b.x));
            for c in full { match cols.last_mut() { Some(k) if c.x < k.1 => k.1 = k.1.max(c.x + c.w), _ => cols.push((c.x, c.x + c.w)) } }
        }
        if cols.len() < 2 { let mut l: Vec<Line> = rows[i].clone(); if mostly_rtl(l.iter()) { l.reverse() } out.extend(l.into_iter().map(Item::Line)); i += 1; continue }
        let near = |c: Rect| { let mut best = (0, f64::NEG_INFINITY); for (n, k) in cols.iter().enumerate() { let s = k.1.min(c.x + c.w) - k.0.max(c.x); if s > best.1 { best = (n, s) } } best.0 };
        let mut grid: Vec<Vec<String>> = vec![];
        for r in part {
            if r.len() != 1 || grid.is_empty() { grid.push(vec![String::new(); cols.len()]) }
            let row = grid.last_mut().unwrap();
            for c in r { let cell = &mut row[near(c.rect)]; if !cell.is_empty() { cell.push(' ') } *cell += trim(&text_of(&c.spans)) }
        }
        let all = || part.iter().flatten().map(|l| l.rect);
        let (x, y) = (low(all().map(|c| c.x)), low(all().map(|c| c.y)));
        let mut widths: Vec<f64> = cols.iter().enumerate().map(|(n, c)| cols.get(n + 1).map_or(c.1 + 6.0, |q| q.0) - c.0).collect();
        let rtl = mostly_rtl(part.iter().flatten());
        if rtl { widths.reverse(); for r in &mut grid { r.reverse() } }
        out.push(Item::Table(Table { rows: grid, rtl, widths, rect: Rect { x, y, w: high(all().map(|c| c.x + c.w)) - x, h: high(all().map(|c| c.y + c.h)) - y } }));
        i = j;
    }
    out
}
static BULLET: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^([•▪●◦‣·*–-]|\(?[0-9]{1,3}[.)]|\(?[a-zçğıöşü][.)])\s").unwrap());
/// Satır sonunda tireyle bölünmüş sözcük: tireden önce harf, sonraki satırda küçük harf.
pub fn hyphen(end: &str, next: &str) -> bool {
    let mut c = end.chars().rev();
    matches!(c.next(), Some('-' | '\u{ad}')) && c.next().is_some_and(|c| matches!(get_general_category(c), Gc::UppercaseLetter | Gc::LowercaseLetter | Gc::TitlecaseLetter | Gc::ModifierLetter | Gc::OtherLetter)) && next.chars().next().is_some_and(|c| get_general_category(c) == Gc::LowercaseLetter)
}
fn to_paras(items: Vec<Item>, width: f64) -> Vec<Block> {
    let mut weight: Vec<(f64, usize)> = vec![];
    let mut edges: [Vec<(f64, f64)>; 2] = [vec![], vec![]];
    // Sağdan sola satırlar aynadaki yerleriyle ölçülür: onlarda satır sağda başlar, solda biter.
    let seat = |r: Rect, rtl: bool| if rtl { Rect { x: width - r.x - r.w, ..r } } else { r };
    for i in &items { if let Item::Line(l) = i { for rtl in [false, true] { let r = seat(l.rect, rtl); edges[rtl as usize].push((r.x, r.x + r.w)) } let n = len16(&text_of(&l.spans)); match weight.iter_mut().find(|w| w.0 == l.size) { Some(w) => w.1 += n, None => weight.push((l.size, n)) } } }
    weight.sort_by(|a, b| b.1.cmp(&a.1));
    let body = weight.first().map_or(11.0, |w| w.0);
    let mut out: Vec<Block> = vec![];
    for i in items {
        let l = match i { Item::Table(t) => { out.push(Block::Table(t)); continue } Item::Line(l) => l };
        let text = text_of(&l.spans);
        if let Some(Block::Para(p)) = out.last_mut() {
            let last = p.lines.last().unwrap();
            let (r, prev, px) = (seat(l.rect, l.rtl), seat(last.rect, l.rtl), seat(p.rect, l.rtl).x);
            let step = r.y - prev.y;
            let right = high(edges[l.rtl as usize].iter().filter(|o| (o.0 - px).abs() < 40.0).map(|o| o.1));
            let full = prev.x + prev.w > right - ((right - px) * 0.15).max(40.0);
            let centered = (prev.x + prev.w / 2.0 - r.x - r.w / 2.0).abs() < 3.0 && (prev.x - r.x).abs() > 8.0;
            if l.rtl == last.rtl && step > 0.0 && step < prev.h * 1.75 && (l.size - last.size).abs() < 1.0 && (full || centered) && (r.x - px).abs() < prev.h * 3.0 + if centered { 500.0 } else { 0.0 } && !BULLET.is_match(&text) {
                let end = p.spans.last_mut().unwrap();
                if hyphen(&end.text, &l.spans[0].text) { end.text.pop(); } else { end.text.push(' ') }
                for (i, s) in l.spans.iter().enumerate() { let end = p.spans.last_mut().unwrap(); if i == 0 && same(&end.style, &s.style) { end.text += &s.text } else { p.spans.push(s.clone()) } }
                let q = &mut p.rect;
                let x = q.x.min(l.rect.x);
                q.w = (q.x + q.w).max(l.rect.x + l.rect.w) - x; q.x = x; q.h = r.y + r.h - q.y;
                p.lines.push(l);
                continue
            }
        }
        let ratio = l.size / body;
        out.push(Block::Para(Para { rect: l.rect, spans: l.spans.clone(), align: Align::Left, level: if len16(&text) >= 120 || ratio < 1.18 { 0 } else if ratio >= 1.7 { 1 } else if ratio >= 1.35 { 2 } else { 3 }, lines: vec![l] }));
    }
    let rects: Vec<Rect> = out.iter().filter_map(|b| if let Block::Para(p) = b { Some(p.rect) } else { None }).collect();
    let (left, right) = (low(rects.iter().map(|r| r.x).chain([width])), high(rects.iter().map(|r| r.x + r.w).chain([0.0])));
    for b in &mut out { if let Block::Para(p) = b {
        let r = p.rect;
        // Sağdan sola paragraf kendiliğinden sağa dayalıdır.
        if p.rtl() { p.align = if (r.x + r.w / 2.0 - width / 2.0).abs() < 8.0 && right - r.x - r.w >= 20.0 { Align::Center } else if r.x - left < 3.0 && r.x + r.w < width * 0.55 { Align::Left } else { Align::Right }; continue }
        if r.x - left < 20.0 { continue }
        if (r.x + r.w / 2.0 - width / 2.0).abs() < 8.0 { p.align = Align::Center } else if right - r.x - r.w < 3.0 && r.x > width * 0.45 { p.align = Align::Right }
    } }
    out
}
pub fn layout(d: &Belge, index: usize, with_images: bool) -> R<Layout> {
    let (width, height) = d.with_page(index, |p| Ok(d.size_of(p)))?;
    let mut blocks = to_paras(to_tables(to_lines(&words(d, index)?)), width);
    if !with_images { return Ok(Layout { width, height, blocks }) }
    if blocks.is_empty() {
        let b = d.render(index, 150.0 / 72.0, View::default())?;
        if b.data.chunks_exact(4).any(|p| p[..3].iter().any(|v| *v < 250)) { let (pw, ph) = (b.width as usize, b.height as usize); blocks.push(Block::Image(Picture { rect: Rect { x: 0.0, y: 0.0, w: width, h: height }, png: png(pw, ph, &b.data), pw, ph })) }
        return Ok(Layout { width, height, blocks })
    }
    let found: Vec<Picture> = d.with_page(index, |page| {
        let mut found = vec![];
        for o in images(d, page) {
            let Some(r) = d.bounds(o).map(|b| d.to_seen(page, b.l, b.t, b.r, b.b)) else { continue };
            // Taranmış sayfanın kendisi yazının altında kalır; yalnızca yazı aktarılır.
            if r.w < 8.0 || r.h < 8.0 || r.w * r.h > width * height * 0.85 || found.len() > 200 { continue }
            if let Some(b) = take_bitmap(d, unsafe { (d.m.FPDFImageObj_GetRenderedBitmap)(d.doc, page, o) }) { found.push(Picture { rect: r, png: png(b.width, b.height, &b.data), pw: b.width, ph: b.height }) }
        }
        Ok(found)
    })?;
    for f in found { let at = blocks.iter().position(|b| !matches!(b, Block::Image(_)) && b.rect().y > f.rect.y).unwrap_or(blocks.len()); blocks.insert(at, Block::Image(f)) }
    Ok(Layout { width, height, blocks })
}
impl Belge {
    /// Sayfanın okuma sırasındaki metni.
    pub fn reading(&self, index: usize) -> R<Vec<ReadBlock>> {
        Ok(layout(self, index, false)?.blocks.into_iter().filter_map(|b| match b {
            Block::Para(p) => Some(ReadBlock { rect: p.rect, text: trim(&text_of(&p.spans)).into(), level: p.level, rows: None }),
            Block::Table(t) => Some(ReadBlock { rect: t.rect, level: 0, text: t.rows.iter().map(|r| r.iter().filter(|c| !c.is_empty()).map(String::as_str).collect::<Vec<_>>().join(", ")).collect::<Vec<_>>().join(". "), rows: Some(t.rows) }),
            Block::Image(_) => None
        }).collect())
    }
}
