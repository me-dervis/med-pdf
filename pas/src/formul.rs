//! Taranmış sayfada alt alta yazılan formüller: yazıya çevrilince kesirler dağılır, Yunan harfleri yanlış okunur. Yerleri bulunur ki görüntü olarak kalsınlar.
use crate::resim::Yer;

/// Okunmuş sözcük. `slant` 1'den ne kadar büyükse yazı o kadar eğiktir. `sure`: kesin okundu.
pub struct Parca<'a> { pub text: &'a str, pub ink: Yer, pub slant: f64, pub line: usize, pub sure: bool }
/// Çizgi.
#[derive(Clone, Copy)]
pub struct Tire { pub at: f64, pub a: f64, pub b: f64 }

fn right(r: &Yer) -> f64 { r.x + r.w }
fn low(r: &Yer) -> f64 { r.y + r.h }
fn join(l: &[Yer]) -> Yer {
    let f = |k: fn(f64, f64) -> f64, v: fn(&Yer) -> f64| l.iter().map(v).reduce(k).unwrap();
    let (x, y) = (f(f64::min, |r| r.x), f(f64::min, |r| r.y));
    Yer { x, y, w: f(f64::max, right) - x, h: f(f64::max, low) - y }
}
fn middle(r: &Yer) -> f64 { r.x + r.w / 2.0 }
fn holds(r: &Yer, q: &Yer) -> bool { let (x, y) = (middle(q), q.y + q.h / 2.0); x >= r.x && x <= right(r) && y >= r.y && y <= low(r) }
/// Formülün sağ kıyıdaki numarası: (5), (2.1).
fn numbered(t: &str) -> bool {
    let Some(s) = t.strip_prefix('(').and_then(|s| s.strip_suffix(')')) else { return false };
    let s = s.strip_suffix(|c: char| c.is_ascii_lowercase()).unwrap_or(s);
    s.split(['.', '-']).all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
}
fn letters(t: &str, n: usize) -> bool { let mut k = 0; t.chars().any(|c| { k = if c.is_alphabetic() { k + 1 } else { 0 }; k >= n }) }
/// Formülde de geçebilen işlev adları dışındaki uzunca sözcük.
fn wordy(t: &Parca) -> bool {
    if !t.sure || !letters(t.text, 4) { return false }
    let s: String = t.text.strip_prefix('(').unwrap_or(t.text).chars().take(4).map(|c| c.to_ascii_lowercase()).collect();
    !["sinh", "cosh", "tanh", "sin", "cos", "tan", "cot", "log", "exp", "lim", "max", "min"].iter().any(|f| s.starts_with(f))
}

/// Çizginin hem üstünde hem altında ortalanmış, ondan taşmayan kısa yazı varsa kesirdir. Tablo ve alt çizgi değildir.
fn fraction(bar: &Tire, marks: &[Yer], tokens: &[Parca], cap: f64) -> Option<Yer> {
    let long = bar.b - bar.a;
    let near: Vec<Yer> = marks.iter().filter(|m| m.h > cap * 0.3 && right(m) > bar.a - 0.3 * cap && m.x < bar.b + 0.3 * cap).copied().collect();
    let side = |up: bool| -> Option<Yer> {
        // Küçük harfin üstü boştur; payda çizgiden daha uzak görünür.
        let first: Vec<Yer> = near.iter().filter(|m| { let g = if up { bar.at - low(m) } else { m.y - bar.at }; g > -0.15 * cap && g < cap * if up { 1.0 } else { 1.35 } && middle(m) > bar.a && middle(m) < bar.b }).copied().collect();
        if first.is_empty() { return None }
        let band = join(&first);
        let mut row: Vec<Yer> = near.iter().filter(|m| low(m).min(low(&band)) - m.y.max(band.y) > 0.75 * m.h).copied().collect();
        row.sort_by(|a, b| a.x.total_cmp(&b.x));
        // Sütunları ayrık olan satır tablodur.
        let mut end = f64::NEG_INFINITY;
        for (i, m) in row.iter().enumerate() { if i > 0 && m.x - end > cap * 2.0 { return None } end = end.max(right(m)) }
        if row.is_empty() { return None }
        let b = join(&row);
        (!(b.x < bar.a - 0.45 * cap || right(&b) > bar.b + 0.45 * cap || (middle(&b) - (bar.a + bar.b) / 2.0).abs() > cap * 0.8)).then_some(b)
    };
    let (top, bottom) = (side(true)?, side(false)?);
    if long - top.w.max(bottom.w) > cap * 2.2 { return None }
    let words = |r: &Yer| tokens.iter().filter(|t| holds(r, &t.ink) && wordy(t)).count();
    let up = words(&top);
    if up > 1 || words(&bottom) > 1 || (up > 0 && bar.at - low(&top) < 0.25 * cap && long - top.w < 0.6 * cap) { return None }
    Some(join(&[top, bottom]))
}

/// Formüllerin sayfadaki yerleri. `marks`: harf parçaları, `walls`: dikey tablo çizgileri; ölçüler sayfanınkidir.
pub fn formulas(tokens: &[Parca], marks: &[Yer], bars: &[Tire], walls: &[Tire]) -> Vec<Yer> {
    let mut tall: Vec<f64> = tokens.iter().map(|t| t.ink.h).collect();
    tall.sort_by(f64::total_cmp);
    let cap = tall.get(tall.len() >> 1).copied().unwrap_or(0.0) * 0.85;
    if cap == 0.0 { return vec![] }
    let word: Vec<bool> = tokens.iter().map(wordy).collect();
    // Satırlar, ilk görüldükleri sırayla.
    let mut lines: Vec<(usize, Vec<usize>)> = vec![];
    for (i, t) in tokens.iter().enumerate() { match lines.iter_mut().rfind(|l| l.0 == t.line) { Some(l) => l.1.push(i), None => lines.push((t.line, vec![i])) } }
    let prose = |l: &[usize]| l.iter().filter(|&&i| word[i]).count() > 2;
    let mut free = vec![true; tokens.len()];
    for (_, l) in &lines { if prose(l) { for &i in l { free[i] = false } } }
    // Kısa kesir çizgisi harf parçalarının arasındadır.
    let dashes: Vec<Tire> = bars.iter().copied().chain(marks.iter().filter(|m| m.w > cap * 0.8 && m.h < cap * 0.25 && m.w > m.h * 4.0).map(|m| Tire { at: m.y + m.h / 2.0, a: m.x, b: right(m) }))
        .filter(|b| !walls.iter().any(|w| w.at > b.a - 3.0 && w.at < b.b + 3.0 && w.a < b.at + 3.0 && w.b > b.at - 3.0)).collect();
    let mut seeds: Vec<Yer> = dashes.iter().filter_map(|b| fraction(b, marks, tokens, cap)).collect();
    // Türevin paydası (∂x, dy): çizgisi harflere değdiğinden ayrı bulunamasa da üstünde yazı durur.
    for (i, t) in tokens.iter().enumerate() {
        let c: Vec<char> = t.text.chars().collect();
        if !free[i] || c.len() != 2 || !"ad∂ðô".contains(c[0]) || !"xyzrt".contains(c[1]) { continue }
        let mut all: Vec<Yer> = marks.iter().filter(|m| m.h > cap * 0.3 && t.ink.y - low(m) > -0.2 * cap && t.ink.y - low(m) < 1.2 * cap && middle(m) > t.ink.x - 0.5 * cap && middle(m) < right(&t.ink) + 0.5 * cap).copied().collect();
        if !all.is_empty() { all.push(t.ink); seeds.push(join(&all)) }
    }
    let math = |t: &Parca| t.slant > 1.15 && { let s = t.text.trim_matches(|c: char| !c.is_alphabetic()); (1..=3).contains(&s.chars().count()) && s.chars().all(|c| c.is_alphabetic()) };
    // Kesirsiz eşitlik: kısa eğik harfler ve eşittir. Birim tablosunda harfler diktir. Eşittir okunamamışsa birkaç eğik harf aranır.
    for (_, l) in &lines {
        let n = l.iter().filter(|&&i| word[i]).count();
        let slanted = l.iter().filter(|&&i| math(&tokens[i])).count();
        if l.len() > 2 && n < 2 && if l.iter().any(|&i| tokens[i].text.contains('=')) { slanted > 0 } else { n == 0 && slanted > 2 } {
            let all: Vec<Yer> = l.iter().filter(|&&i| !numbered(tokens[i].text)).map(|&i| tokens[i].ink).collect();
            if !all.is_empty() { seeds.push(join(&all)) }
        }
    }
    let mut out: Vec<Yer> = vec![];
    if seeds.is_empty() { return out }
    // Aynı hizada ya da hemen altında, üstünde duran parçalar formülün devamıdır; paragraf satırlarına ve uzaktaki formül numarasına uzanmaz.
    // Alt simge olarak yazılmış uzun sözcük formülün parçasıdır.
    let mut rest: Vec<(Yer, bool)> = tokens.iter().enumerate().filter(|(i, t)| free[*i] && !numbered(t.text)).map(|(i, t)| (t.ink, word[i] && t.ink.h > 0.8 * (cap / 0.85))).collect();
    rest.extend(marks.iter().filter(|m| !tokens.iter().any(|t| holds(&Yer { x: t.ink.x - 1.0, y: t.ink.y - 1.0, w: t.ink.w + 2.0, h: t.ink.h + 2.0 }, m))).map(|m| (*m, false)));
    for mut zone in seeds {
        if out.iter().any(|r| holds(r, &zone)) { continue }
        let mut left = vec![true; rest.len()];
        loop {
            let mut grew = false;
            for (i, (ink, big)) in rest.iter().enumerate() {
                if !left[i] { continue }
                let beside = (ink.x - right(&zone)).max(zone.x - right(ink));
                let over = low(ink).min(low(&zone)) - ink.y.max(zone.y);
                // Formülün kesir çizgisine değen uzun sözcük paydır ya da paydadır.
                let plain = *big && !dashes.iter().any(|d| d.a < ink.x + 2.0 && d.b > right(ink) - 2.0 && d.at > zone.y && d.at < low(&zone) + cap && middle(&zone) > d.a - 6.0 * cap && middle(&zone) < d.b + 6.0 * cap && d.b - d.a - ink.w < 8.0 * cap && (d.at - low(ink)).abs().min((ink.y - d.at).abs()) < 0.7 * cap);
                if if over > 0.4 * ink.h { beside < cap * if plain { 1.2 } else { 2.5 } } else { !plain && over > -0.35 * cap && beside < 0.0 } { zone = join(&[zone, *ink]); left[i] = false; grew = true }
            }
            if !grew { break }
        }
        out.push(zone);
    }
    out
}
