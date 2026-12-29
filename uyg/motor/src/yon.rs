//! Sağdan sola yazılar (Arapça, İbranice). PDF harfleri görünen yerleriyle verir, PDFium'un sırası da karışık satırlarda güvenilmez; okunuş sırası harflerin yerinden kurulur.
use crate::ara::{blank, mark};
use crate::belge::{Belge, Rect};
use crate::pdfium::H;
use std::ffi::c_int;
use unicode_bidi::{BidiClass as B, BidiInfo, Level, bidi_class};
use unicode_normalization::{UnicodeNormalization, char::canonical_combining_class};

pub fn rtl(c: char) -> bool { matches!(bidi_class(c), B::R | B::AL) }
fn ltr(c: char) -> bool { bidi_class(c) == B::L }
/// Yazının sağdan sola ve soldan sağa parçaları; Word ve RTF yönü harften değil bu bölünmeden bilir. Rakam önceki harfe, aradaki boşluk ve noktalama paragrafa (`base`) uyar.
pub fn runs(s: &str, base: bool) -> Vec<(bool, String)> {
    fn put(out: &mut Vec<(bool, String)>, way: bool, s: &str) { match out.last_mut() { _ if s.is_empty() => {} Some(p) if p.0 == way => p.1 += s, _ => out.push((way, s.into())) } }
    let (mut out, mut wait) = (vec![], String::new());
    for c in s.chars() {
        let last = out.last().map_or(base, |p: &(bool, String)| p.0);
        let way = if rtl(c) { true } else if ltr(c) { false } else if c.is_numeric() || mark(c) { last } else { wait.push(c); continue };
        put(&mut out, if way == last { way } else { base }, &std::mem::take(&mut wait));
        put(&mut out, way, c.encode_utf8(&mut [0; 4]));
    }
    put(&mut out, base, &wait);
    out
}
/// `id`: PDFium'daki sırası. `at` ve `base`: harfin çizime başladığı nokta. `gap`: solunda boşluk var.
#[derive(Clone)]
pub struct Harf { pub id: c_int, pub c: char, pub rect: Rect, pub gap: bool, at: f64, base: f64, size: f64 }
/// Sağdan sola harf bulunan satırlar; harfleri soldan sağa, kutuları birbirini izler biçimde. `lo` ve `hi`: sayfa yazısının kenarları.
#[derive(Default)]
pub struct Yon { pub lines: Vec<Vec<Harf>>, lo: f64, hi: f64 }

pub fn lines(d: &Belge, page: H, tp: H) -> Yon {
    let m = d.m;
    let n = unsafe { (m.FPDFText_CountChars)(tp) };
    if !(0..n).any(|i| char::from_u32(unsafe { (m.FPDFText_GetUnicode)(tp, i) }).is_some_and(rtl)) { return Yon::default() }
    let mut all = vec![];
    for i in 0..n { unsafe {
        let Some(code) = d.letter_code(tp, i) else { continue };
        let c = if code == 2 { '-' } else { char::from_u32(code).unwrap_or('\u{fffd}') };
        // Yön işaretleri çizilmez, sıra zaten yerden bulunur.
        if c < ' ' || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { continue }
        let (mut v, mut k, mut x, mut y) = ([0f32; 4], [0f32; 6], 0.0, 0.0);
        if (m.FPDFText_GetLooseCharBox)(tp, i, v.as_mut_ptr()) == 0 || (m.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y) == 0 { continue }
        let v = v.map(f64::from);
        // Dikey ve çapraz yazıda satır, soldan sağa dizilmez.
        let scale = if (m.FPDFText_GetMatrix)(tp, i, k.as_mut_ptr()) != 0 { (k[2] as f64).hypot(k[3] as f64) } else { 1.0 };
        let (o, way) = (d.to_seen(page, x, y, x, y), d.to_seen(page, x, y, x + k[0] as f64 * 40.0, y + k[1] as f64 * 40.0));
        if way.h > way.w * 0.12 { continue }
        all.push(Harf { id: i, c, rect: d.to_seen(page, v[0], v[1], v[2], v[3]), gap: false, at: o.x, base: o.y, size: (m.FPDFText_GetFontSize)(tp, i).abs() * scale });
    } }
    let ink = || all.iter().filter(|h| !blank(h.c)).map(|h| h.rect);
    let (lo, hi) = (ink().fold(f64::INFINITY, |a, r| a.min(r.x)), ink().fold(0.0, |a: f64, r| a.max(r.x + r.w)));
    let mut rows: Vec<Vec<Harf>> = vec![];
    for h in all { match rows.last_mut() { Some(l) if (l[0].base - h.base).abs() < 0.5 * if blank(h.c) || blank(l[0].c) { l[0].size.max(h.size) } else { l[0].size.min(h.size) } => l.push(h), _ => rows.push(vec![h]) } }
    // Word, tek çizimdeki harfleri ters adlandırır: lam-elif "ال" okunur. Tek çizimde elif lamdan önce gelmez, bu yüzden dosyayı ele verir.
    let flipped = rows.iter().any(|l| l.chunk_by(|a, b| a.at == b.at && a.base == b.base).any(|g| matches!(g.iter().map(|h| h.c).collect::<String>().as_str(), "ال" | "أل" | "إل" | "آل" | "هللا" | "لاير")));
    Yon { lines: rows.into_iter().filter(|l| l.iter().any(|h| rtl(h.c))).map(|l| arrange(l, flipped)).collect(), lo, hi }
}
/// Satırın harflerini soldan sağa dizer; işaretler (hareke, nokta) kendi harfinin hemen ardında kalır.
fn arrange(list: Vec<Harf>, flipped: bool) -> Vec<Harf> {
    let (blanks, list): (Vec<Harf>, Vec<Harf>) = list.into_iter().partition(|h| blank(h.c));
    // Word, harflerin üstüne de boşluk yazar; yalnızca harflerin arasına düşen sayılır.
    let blanks: Vec<f64> = blanks.iter().filter(|h| h.rect.w > 0.5).map(|h| h.at + h.rect.w / 2.0).filter(|s| !list.iter().any(|h| !mark(h.c) && *s > h.rect.x + 0.1 && *s < h.rect.x + h.rect.w - 0.1)).collect();
    // Bir çizim birkaç harf taşıyabilir (لا); PDFium o harflerin hepsine aynı başlangıcı yazar.
    let mut signs: Vec<Vec<Harf>> = vec![];
    for h in list { match signs.iter_mut().rev().take(8).find(|g| (g[0].at - h.at).abs() < 0.06 && (g[0].base - h.base).abs() < 0.06) { Some(g) => g.push(h), _ => signs.push(vec![h]) } }
    for g in &mut signs { if mark(g[0].c) || flipped && g.len() > 1 && rtl(g[0].c) { g.reverse() } }
    let (alone, mut signs): (Vec<_>, Vec<_>) = signs.into_iter().partition(|g| g.iter().all(|h| mark(h.c)));
    let ends = |g: &[Harf]| (g.iter().fold(f64::INFINITY, |a, h| a.min(h.rect.x)), g.iter().fold(f64::NEG_INFINITY, |a, h| a.max(h.rect.x + h.rect.w)));
    let mut spans: Vec<(f64, f64)> = signs.iter().map(|g| ends(g)).collect();
    for g in alone {
        let (a, b) = ends(&g);
        let (mid, far) = ((a + b) / 2.0, |s: &(f64, f64)| (s.0 - (a + b) / 2.0).max((a + b) / 2.0 - s.1).max(0.0));
        match (0..signs.len()).min_by(|&i, &j| far(&spans[i]).total_cmp(&far(&spans[j])).then((spans[i].0 + spans[i].1 - 2.0 * mid).abs().total_cmp(&(spans[j].0 + spans[j].1 - 2.0 * mid).abs()))) { Some(i) => signs[i].extend(g), None => { spans.push((a, b)); signs.push(g) } }
    }
    let mut order: Vec<usize> = (0..signs.len()).collect();
    order.sort_by(|&i, &j| signs[i][0].at.total_cmp(&signs[j][0].at));
    // Kimi harfin kutusu yalnızca çizilen kısmıdır; satırdaki en yüksek kutu ötekilere de verilir.
    let Rect { y, h, .. } = signs.iter().flatten().map(|h| h.rect).max_by(|a, b| a.h.total_cmp(&b.h)).unwrap_or(Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 });
    let size = signs.iter().flatten().fold(0.0, |a: f64, h| a.max(h.size));
    let mut bases: Vec<f64> = signs.iter().flatten().filter(|h| h.size > size * 0.8).map(|h| h.base).collect();
    bases.sort_by(f64::total_cmp);
    let base = bases.get(bases.len() / 2).copied().unwrap_or(0.0);
    let mut out: Vec<Harf> = vec![];
    for i in order {
        let (x, right) = spans[i];
        let mut units: Vec<Vec<Harf>> = vec![];
        for h in std::mem::take(&mut signs[i]) { match units.last_mut() { Some(u) if mark(h.c) => u.push(h), _ => units.push(vec![h]) } }
        for u in &mut units { u[1..].sort_by_key(|h| canonical_combining_class(h.c)) }
        if units.iter().flatten().any(|h| rtl(h.c)) { units.reverse() }
        let g: Vec<Harf> = units.into_iter().flatten().collect();
        let mut gap = true;
        let mut from = x;
        if let Some(l) = out.last_mut() {
            let end = l.rect.x + l.rect.w;
            let (a, b) = (l.at, g[0].at);
            gap = blanks.iter().any(|s| *s > a && *s < b) || x - end > 0.24 * size;
            // Kutular boşluğa göre ayarlanır ki sonraki adımlar aralığa bakınca aynı sonuca varsın.
            let to = if gap { end.min(x - 0.15 * h) } else { x }.max(l.rect.x + 0.02);
            l.rect.w = to - l.rect.x;
            from = x.max(to);
        }
        let w = (right - from).max(0.05 * g.len() as f64) / g.len() as f64;
        for (k, h0) in g.into_iter().enumerate() {
            let full = h0.size > size * 0.8;
            let r = Rect { x: from + w * k as f64, y: if full { y } else { h0.rect.y }, w, h: if full { h } else { h0.rect.h } };
            out.push(Harf { rect: r, gap: gap && k == 0, base: if full { base } else { h0.base }, ..h0 });
        }
    }
    out
}
impl Harf { pub fn base(&self) -> f64 { self.base } }
impl Yon {
    /// Harflerin gezileceği sıra: sağdan sola harfli satırlar soldan sağa, ötekiler PDFium'daki yerinde.
    pub fn order(&self, n: c_int) -> Vec<(c_int, Option<&Harf>)> {
        let mut own: Vec<Option<usize>> = vec![None; n.max(0) as usize];
        for (k, l) in self.lines.iter().enumerate() { for h in l { own[h.id as usize] = Some(k) } }
        let mut done = vec![false; self.lines.len()];
        (0..n).flat_map(|i| match own[i as usize] { None => vec![(i, None)], Some(k) if std::mem::replace(&mut done[k], true) => vec![], Some(k) => self.lines[k].iter().map(|h| (h.id, Some(h))).collect() }).collect()
    }
    /// Satırın okunuş sırasındaki parçaları: yönü, yeri, harfleri ve her harfin PDFium'daki sırası. Geniş boşluk parçayı böler.
    pub fn parts(&self, line: &[Harf]) -> Vec<(Rect, Vec<(c_int, char)>)> {
        let mut segs: Vec<Vec<&Harf>> = vec![];
        for h in line { match segs.last_mut() { Some(s) if h.rect.x - s.last().map_or(0.0, |p| p.rect.x + p.rect.w) < 1.1 * h.rect.h => s.push(h), _ => segs.push(vec![h]) } }
        let mut right = 0i32;
        let mut out: Vec<_> = segs.into_iter().map(|s| {
            let text: Vec<(c_int, char)> = s.iter().enumerate().flat_map(|(i, h)| [(h.gap && i > 0).then_some((h.id, ' ')), Some((h.id, h.c))]).flatten().collect();
            let (a, b) = (s[0].rect, s[s.len() - 1].rect);
            let r = Rect { x: a.x, y: a.y.min(b.y), w: b.x + b.w - a.x, h: a.h.max(b.h) };
            let (back, text) = read(&text, |t| t.1, (r.x, r.x + r.w), (self.lo, self.hi));
            if text.iter().any(|(_, c)| rtl(*c) || ltr(*c)) { right += if back { 1 } else { -1 } }
            (r, text.into_iter().map(|((id, _), c)| (id, c)).collect())
        }).collect();
        if right > 0 { out.reverse() }
        out
    }
}
/// Parçanın yönü: içinde Latin harf yoksa sağdan sola; varsa hangi kenara dayandığına, o da belli değilse çoğunluğa bakılır.
fn is_back(line: &[char], own: (f64, f64), page: (f64, f64)) -> bool {
    let (r, l) = (line.iter().filter(|c| rtl(**c)).count(), line.iter().filter(|c| ltr(**c)).count());
    if r == 0 || l == 0 { return r > 0 }
    match (own.0 - page.0 < 3.0, page.1 - own.1 < 3.0) { (true, false) => false, (false, true) => true, _ => r >= l }
}
fn mirror(c: char) -> char { const P: &str = "()[]{}<>«»‹›≤≥⟨⟩⟦⟧"; P.chars().position(|p| p == c).map_or(c, |i| P.chars().nth(i ^ 1).unwrap()) }
/// PDFium ayraçların kimini aynalar, kimini bırakır; görünen biçim, soldan sağa eşleşmeden ve çevresindeki boşluktan bulunur.
fn shaped(seen: &[char]) -> Vec<char> {
    let mut out = seen.to_vec();
    let mut open: Vec<char> = vec![];
    for i in 0..out.len() {
        let c = out[i];
        if !"()[]{}«»‹›".contains(c) { continue }
        let left = if "([{«‹".contains(c) { c } else { mirror(c) };
        let (before, after) = (i > 0 && !blank(out[i - 1]), out.get(i + 1).is_some_and(|c| c.is_alphanumeric() || "([{«‹".contains(*c)));
        let closes = if open.contains(&left) { before || !after } else { before && !after };
        out[i] = if closes { mirror(left) } else { left };
        if !closes { open.push(left) } else if let Some(k) = open.iter().rposition(|o| *o == left) { open.truncate(k) }
    }
    out
}
/// Soldan sağa dizili parçayı okunuş sırasına çevirir. `own` ve `page`: parçanın ve sayfa yazısının sol ve sağ kenarı.
pub fn read<T: Clone>(line: &[T], of: impl Fn(&T) -> char, own: (f64, f64), page: (f64, f64)) -> (bool, Vec<(T, char)>) {
    let seen: Vec<char> = line.iter().map(&of).collect();
    let back = is_back(&seen, own, page);
    let out = logical(&seen, back).into_iter().map(|(i, c)| (line[i].clone(), c)).collect();
    (back, out)
}
/// Görünen sıradan okunuş sırasına: Unicode'un iki yönlü yazı kuralı kendi tersidir. Ayraçlar göründüğü biçimden yazıldığı biçime döner.
fn logical(seen: &[char], back: bool) -> Vec<(usize, char)> {
    let seen = &shaped(seen)[..];
    let mut units: Vec<std::ops::Range<usize>> = vec![];
    for (i, c) in seen.iter().enumerate() { match units.last_mut() { Some(u) if mark(*c) => u.end = i + 1, _ => units.push(i..i + 1) } }
    // Latin sözcüğün ardındaki sayı onunla okunur ("ISO 9001"); ters dizilince bu bağ kaybolmasın.
    let (mut latin, mut digit) = (false, false);
    let mut text: Vec<char> = units.iter().map(|u| {
        let c = seen[u.start];
        if ltr(c) { latin = true } else if rtl(c) { latin = false }
        digit = match bidi_class(c) { B::EN => true, B::ET => digit, _ => false };
        if blank(c) || c.is_control() { ' ' } else if !back { c } else if latin && digit { 'a' } else { mirror(c) }
    }).collect();
    if back { text.reverse(); units.reverse() }
    let text: String = text.into_iter().collect();
    let info = BidiInfo::new(&text, Some(if back { Level::rtl() } else { Level::ltr() }));
    let mut list: Vec<(std::ops::Range<usize>, u8)> = units.into_iter().zip(text.char_indices().map(|(i, _)| info.levels[i].number())).collect();
    for level in (back as u8 + 1..=list.iter().map(|x| x.1).max().unwrap_or(0)).rev() {
        let mut i = 0;
        while i < list.len() { let n = list[i..].iter().take_while(|x| x.1 >= level).count(); list[i..i + n].reverse(); i += n.max(1) }
    }
    list.into_iter().flat_map(|(u, level)| u.map(move |i| (i, level))).flat_map(|(i, level)| {
        let c = if level % 2 == 1 { mirror(seen[i]) } else { seen[i] };
        // Arapçanın harf biçimleri (ﻼ) tek harfe döner ki aranabilsin.
        let s: Vec<char> = if matches!(c, '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{fefc}') { c.nfkc().filter(|c| !blank(*c)).collect() } else { vec![c] };
        s.into_iter().map(move |c| (i, c))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn said(seen: &str, back: bool) -> String { logical(&seen.chars().collect::<Vec<_>>(), back).into_iter().map(|x| x.1).collect() }
    /// Yazılışı ters çevirir: yalnızca sağdan sola harf taşıyan yazının görünen hali.
    fn seen(s: &str) -> String { s.chars().rev().collect() }
    #[test] fn pure_hebrew() { assert_eq!(said(&seen("שלום עולם, מה נשמע?"), true), "שלום עולם, מה נשמע?") }
    #[test] fn pure_arabic() {
        assert_eq!(said(&seen("مرحبا بالعالم."), true), "مرحبا بالعالم.");
        // Harf biçimleri ve tek çizimde lam-elif.
        assert_eq!(said("\u{fee2}\u{fefc}\u{feb3}", true), "سلام");
    }
    #[test] fn marks_stay_on_their_letter() {
        assert_eq!(said("ם\u{5d5}\u{5b9}ל\u{5e9}\u{5b8}\u{5c1}", true), "ש\u{5b8}\u{5c1}לו\u{5b9}ם");
    }
    #[test] fn latin_words_and_numbers_keep_their_order() {
        assert_eq!(said(&["ISO 9001", &seen(" לפי תקן "), "1234", &seen("סעיף ")].concat(), true), "סעיף 1234 לפי תקן ISO 9001");
        assert_eq!(said(&["25%", &seen("הנחה של ")].concat(), true), "הנחה של 25%");
        // Arapçada yüzde işareti sayının soluna geçer, Arap rakamları da soldan sağa yazılır.
        assert_eq!(said(&["%25", &seen("خصم ")].concat(), true), "خصم 25%");
        assert_eq!(said(&["٩٩٫٥٠", &seen("السعر ")].concat(), true), "السعر ٩٩٫٥٠");
        assert_eq!(said(&["The word ", &seen("שלום עולם"), " means peace 42."].concat(), false), "The word שלום עולם means peace 42.");
    }
    #[test] fn brackets_open_before_they_close() {
        for (l, r) in [('(', ')'), (')', '('), ('(', '(')] { assert_eq!(said(&format!("{} {l}{}{r} {}", seen("הוא"), seen("כולל מס"), seen("המחיר")), true), "המחיר (כולל מס) הוא") }
        assert_eq!(said(&[&seen("עליכם"), " (PDF 12) ", &seen("שלום")].concat(), true), "שלום (PDF 12) עליכם");
        assert_eq!(said(&[&seen("סעיף ראשון"), " (", "א"].concat(), true), "א) סעיף ראשון");
        assert_eq!(said(&["see (", &seen("שלום"), ") here"].concat(), false), "see (שלום) here");
    }
    #[test] fn runs_split_where_direction_turns() {
        let of = |s: &str, base| runs(s, base).into_iter().map(|r| r.1).collect::<Vec<_>>();
        assert_eq!(of("מילה PDF 12 באמצע.", true), ["מילה ", "PDF 12", " באמצע."]);
        assert_eq!(of("see שלום 42, ok", false), ["see ", "שלום 42", ", ok"]);
    }
    #[test] fn direction_from_edges_or_majority() {
        let c = |s: &str| s.chars().collect::<Vec<_>>();
        assert!(is_back(&c("Microsoft Word תכנת"), (100.0, 500.0), (50.0, 500.0)));
        assert!(!is_back(&c("ab שלום עולם"), (50.0, 200.0), (50.0, 500.0)));
        assert!(is_back(&c("ab שלום"), (50.0, 500.0), (50.0, 500.0)) && !is_back(&c("abcde שלום"), (90.0, 300.0), (50.0, 500.0)));
        assert!(!is_back(&c("Türkçe 12"), (100.0, 500.0), (50.0, 500.0)));
    }
}
