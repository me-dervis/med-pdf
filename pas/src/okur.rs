//! Tesseract'ı yönetir: sayfayı okur, emin olunamayanı yeniden okur, Türkçe harfleri görüntüden doğrular, üst ve alt simgeleri ayırır.
use crate::resim::{Cizgi, INK, Kagit, Kutu, Resim, round};
use std::cell::Cell;
use std::collections::HashSet;
use std::ffi::{CString, c_char, c_void};
use std::sync::atomic::{AtomicI32, Ordering::Relaxed};

/// Testte kaç okuma çöksün.
pub static DENEME: AtomicI32 = AtomicI32::new(0);
type Tess = *mut c_void;
type Out = *mut c_void;
/// Okunan satırların toplandığı liste.
unsafe fn list<'a>(o: Out) -> &'a mut Vec<Satir> { unsafe { &mut *(o as *mut Vec<Satir>) } }
unsafe extern "C" {
    fn tess_ac(langs: *const c_char) -> Tess;
    fn tess_kapat(t: Tess);
    fn tess_ayar(t: Tess, k: *const c_char, v: *const c_char) -> bool;
    fn tess_mod(t: Tess, mode: i32);
    fn tess_resim(t: Tess, gray: *const u8, w: i32, h: i32) -> bool;
    fn tess_alan(t: Tess, x: i32, y: i32, w: i32, h: i32);
    fn tess_egim(t: Tess, slope: *mut f64) -> bool;
    fn tess_oku(t: Tess, to: Out, line: extern "C" fn(Out, *const Kutu), word: extern "C" fn(Out, *const Kutu, i32, *const u8, usize), sign: extern "C" fn(Out, *const Kutu, i32, *const u8, usize)) -> bool;
}
fn text(p: *const u8, n: usize) -> String { if n == 0 { String::new() } else { String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned() } }
extern "C" fn on_line(to: Out, b: *const Kutu) { unsafe { list(to).push(Satir { baseline: *b, words: vec![] }) } }
extern "C" fn on_word(to: Out, b: *const Kutu, conf: i32, p: *const u8, n: usize) { unsafe { list(to).last_mut().unwrap().words.push(Bulunan { text: text(p, n), bbox: *b, conf: conf as f64, symbols: vec![] }) } }
extern "C" fn on_sign(to: Out, b: *const Kutu, conf: i32, p: *const u8, n: usize) { unsafe { list(to).last_mut().unwrap().words.last_mut().unwrap().symbols.push(Harf { text: text(p, n), bbox: *b, conf: conf as f64 }) } }

#[derive(Clone)]
struct Harf { text: String, bbox: Kutu, conf: f64 }
struct Bulunan { text: String, bbox: Kutu, conf: f64, symbols: Vec<Harf> }
struct Satir { baseline: Kutu, words: Vec<Bulunan> }

/// `up`: üst simge, `low`: alt simge. `glue`: önceki parçaya boşluksuz bitişik. `was`: alt simge değilse asıl okunduğu harf. `foot`: harflerinin ölçülen taban çizgisi.
#[derive(Clone, Default, Debug)]
pub struct Sozcuk { pub text: String, pub conf: f64, pub box_: Kutu, pub up: bool, pub low: bool, was: String, pub glue: bool, pub foot: Option<f64> }
pub struct Dizi { pub baseline: Kutu, pub words: Vec<Sozcuk> }
/// Tesseract okurken çöktü ya da başlamadı.
pub enum Hata { Coktu, Diger(&'static str) }
type R<T> = Result<T, Hata>;

/// Bütün sayfa, tek satır, tek sözcük.
const PAGE: i32 = 3; const ROW: i32 = 7; const ONE: i32 = 8;
/// Bu güvenin altında kalan sözcük yeniden okunur.
const SURE: f64 = 80.0;
/// Üst simgenin sanıldığı işaretler.
const ODD: &str = "?*'\"’”°®™";
/// Satırın altına sarkan harfler ve işaretler; taban çizgisi bunlardan okunmaz.
const HANGS: &str = "gjpqyçşğÇŞ,;()[]{}|/\\@Q$_ρμβγ";
fn has(t: &str, set: &str) -> bool { t.chars().any(|c| set.contains(c)) }
fn letter(t: &str) -> bool { t.chars().any(char::is_alphabetic) }
fn digit(t: &str) -> bool { t.bytes().any(|c| c.is_ascii_digit()) }
fn digits_only(t: &str) -> bool { !t.is_empty() && t.bytes().all(|c| c.is_ascii_digit()) }
fn len(t: &str) -> usize { t.chars().count() }
/// Yalnızca harflerden oluşan sözcük; harf yerine geçmiş bir ve dik çizgi de sayılır.
fn letters(t: &str) -> bool {
    let s = t.strip_suffix(['.', ',', ';', ':']).unwrap_or(t);
    !s.is_empty() && letter(t) && s.chars().all(|c| c.is_alphabetic() || "1|!/-".contains(c))
}
fn alike(t: &str) -> String { t.chars().map(|c| if "ıİI1|!l".contains(c) { 'i' } else { c }).collect::<String>().to_lowercase() }
fn bars_only(t: &str) -> bool { !t.is_empty() && t.chars().all(|c| "-–—=~_".contains(c)) }
/// Büyük harfle (ve en çok bir küçük harfle) biten parça: Bi, Fe, O.
fn formula(t: &str) -> bool {
    let c: Vec<char> = t.chars().rev().collect();
    let k = c.first().is_some_and(|c| c.is_lowercase()) as usize;
    c.get(k).is_some_and(|c| c.is_uppercase()) && c.get(k + 1).is_none_or(|c| !c.is_lowercase())
}

#[derive(Clone, Copy, PartialEq)]
enum Tur { Yazi, Ust, Alt, Nokta }
/// Satırın ölçüleri: taban çizgisi, büyük harf boyu, küçük harf boyu.
#[derive(Clone, Copy)]
struct Olcu { x0: f64, y0: f64, slope: f64, cap: f64, low: f64 }
impl Olcu { fn foot(&self, x: f64) -> f64 { self.y0 + self.slope * (x - self.x0) } }
fn mid(a: i32, b: i32) -> f64 { (a + b) as f64 / 2.0 }
fn mx(b: &Kutu) -> f64 { mid(b.x0, b.x1) }
fn my(b: &Kutu) -> f64 { mid(b.y0, b.y1) }
pub fn wide(b: &Kutu) -> f64 { (b.x1 - b.x0 + 1) as f64 }
pub fn high(b: &Kutu) -> f64 { (b.y1 - b.y0 + 1) as f64 }
fn middle(mut v: Vec<f64>) -> f64 { v.sort_by(f64::total_cmp); v[v.len() >> 1] }
fn within(b: &Kutu, x: f64, y: f64, pad: f64) -> bool { x >= b.x0 as f64 - pad && x <= b.x1 as f64 + pad && y >= b.y0 as f64 - pad && y <= b.y1 as f64 + pad }
fn holds(b: &Kutu, q: &Kutu, pad: f64) -> bool { within(b, mx(q), my(q), pad) }
fn join(l: &[Kutu]) -> Kutu { l.iter().copied().reduce(|a, b| Kutu { x0: a.x0.min(b.x0), y0: a.y0.min(b.y0), x1: a.x1.max(b.x1), y1: a.y1.max(b.y1) }).unwrap() }
/// İnce çizginin soluk kenarı da işarete dâhildir.
fn grow(b: Kutu) -> Kutu { Kutu { x0: b.x0 - 2, y0: b.y0 - 2, x1: b.x1 + 2, y1: b.y1 + 2 } }
fn score(l: &[Sozcuk]) -> f64 { let n: usize = l.iter().map(|w| len(&w.text)).sum(); l.iter().map(|w| w.conf * len(&w.text) as f64).sum::<f64>() / n.max(1) as f64 }
/// Harfler arasından daha geniş boşluk: sözcük sınırı.
fn split(list: &[Kutu], gap: f64) -> Vec<Vec<Kutu>> {
    let mut l = list.to_vec();
    l.sort_by_key(|b| b.x0);
    let (mut out, mut end): (Vec<Vec<Kutu>>, _) = (vec![], f64::NEG_INFINITY);
    for b in l { if b.x0 as f64 - end > gap { out.push(vec![]) } out.last_mut().unwrap().push(b); end = end.max(b.x1 as f64) }
    out
}

impl Kagit {
    fn at(&self, x: i32, y: i32) -> u8 { self.gray[y as usize * self.w + x as usize] }
    /// Alandaki mürekkebin sınırları.
    fn inked(&self, b: Kutu) -> Option<Kutu> {
        let mut o = Kutu { x0: i32::MAX, y0: i32::MAX, x1: -1, y1: -1 };
        for y in b.y0.max(0)..=b.y1.min(self.h as i32 - 1) { for x in b.x0.max(0)..=b.x1.min(self.w as i32 - 1) { if self.at(x, y) < INK { o = Kutu { x0: o.x0.min(x), y0: o.y0.min(y), x1: o.x1.max(x), y1: o.y1.max(y) } } } }
        (o.x1 >= 0).then_some(o)
    }
    /// Harfin altındaki mürekkep kenarından giren alt çizgi mi? Çengel harfin ortasında durur.
    fn under(&self, b: Kutu, foot: f64, cap: f64) -> bool { self.inked(Kutu { y0: round(foot + cap * 0.1), ..b }).is_some_and(|i| ((i.x0 - b.x0) as f64) < wide(&b) * 0.1 || ((b.x1 - i.x1) as f64) < wide(&b) * 0.1) }
    /// Harfin üstünde, düşük çözünürlükte sönük kaldığı için mürekkep sayılmamış bir nokta var mı?
    fn dotted(&self, b: &Kutu, cap: f64) -> bool {
        let mut rows = 0;
        // İlk sıralar harfin kendi bulanık kenarıdır.
        let mut y = round(b.y0 as f64 - cap * 0.5).max(0);
        while (y as f64) < b.y0 as f64 - (cap * 0.1).max(2.0) { if (b.x0..=b.x1).any(|x| self.at(x, y) < 215) { rows += 1 } y += 1 }
        rows as f64 >= (cap * 0.08).max(2.0)
    }
    /// Yatık çizgilerden oluşan işarette kaç çizgi var: eşittirde iki, tirede bir. Harfse sıfır.
    fn stripes(&self, list: &[Kutu], cap: f64) -> usize {
        if list.len() > 2 { return 0 }
        let b = join(list);
        if wide(&b) < cap * 0.25 || wide(&b) > cap * 1.6 || high(&b) > cap * 0.62 || wide(&b) < high(&b) * 1.1 || !list.iter().all(|x| wide(x) > 0.8 * wide(&b) && wide(x) > high(x) * 1.1) { return 0 }
        let pad = if list.len() > 1 { 0 } else { round(cap * 0.35) };
        let rows: Vec<f64> = ((b.y0 - pad).max(0)..=(self.h as i32 - 1).min(b.y1 + pad)).map(|y| (b.x0..=b.x1).map(|x| 255.0 - self.at(x, y) as f64).sum::<f64>() / wide(&b)).collect();
        let cut = rows.iter().copied().fold(f64::NEG_INFINITY, f64::max) * 0.6;
        let mut runs: Vec<(usize, usize)> = vec![];
        for (y, &v) in rows.iter().enumerate() { if v >= cut { match runs.last_mut() { Some(r) if r.1 + 1 == y => r.1 = y, _ => runs.push((y, y)) } } }
        if runs.iter().any(|(a, z)| (z - a + 1) as f64 > cap * 0.3) { return 0 }
        // İki yanı boşsa çizgidir; üstündeki ya da altındaki harf buraya karışmamalı.
        if runs.len() <= 2 { runs.len() } else { 0 }
    }
    /// Artı: ortasından boydan boya iki çizgi geçer, dört köşesi boştur.
    fn cross(&self, b: &Kutu) -> bool {
        let (w, h) = (b.x1 - b.x0 + 1, b.y1 - b.y0 + 1);
        if w < 7 || (w - h).abs() as f64 > 0.2 * h as f64 { return false }
        let (cx, cy) = (round(mx(b)), round(my(b)));
        let dark = |x: i32, y: i32| x >= 0 && y >= 0 && x < self.w as i32 && y < self.h as i32 && self.at(x, y) < INK;
        let part = |n: i32, f: &dyn Fn(i32) -> bool| (0..n).filter(|&i| f(i)).count() as f64 / n as f64;
        if part(w, &|i| (-1..2).any(|o| dark(b.x0 + i, cy + o))) < 0.9 || part(h, &|i| (-1..2).any(|o| dark(cx + o, b.y0 + i))) < 0.9 { return false }
        let (qw, qh) = ((w as f64 * 0.32).floor() as i32, (h as f64 * 0.32).floor() as i32);
        [(b.x0, b.y0), (b.x1 - qw + 1, b.y0), (b.x0, b.y1 - qh + 1), (b.x1 - qw + 1, b.y1 - qh + 1)].iter().all(|&(x, y)| part(qw * qh, &|i| dark(x + i % qw, y + i / qw)) < 0.05)
    }
    /// Köşeli ayracın sırtı düz, yuvarlak ayracınki kavislidir.
    fn square(&self, b: &Kutu, left: bool) -> bool {
        let w = b.x1 - b.x0 + 1;
        let edge = |f: f64| { let y = round(b.y0 as f64 + (high(b) - 1.0) * f); (0..w).find(|i| self.at(if left { b.x0 + i } else { b.x1 - i }, y) < INK).unwrap_or(w) as f64 };
        (edge(0.1) + edge(0.9)) / 2.0 - edge(0.5) < 0.18 * w as f64
    }
}

/// Harfin kaba eni, küçük harf boyuna göre.
fn span(t: &str) -> f64 {
    let Some(c) = t.chars().next() else { return 0.5 };
    if "iıljtfIİ1!|'’.,:;()[]-".contains(c) { 0.5 } else if "mwMWĞGOÖQ%&@DHNKUÜAVXY—".contains(c) { 1.4 } else if c.is_uppercase() { 1.2 } else { 0.95 }
}
/// `b`: harfin kendisi; bitişik harflerde payına düşen dilim. `all`: üstündeki işaretlerle birlikte.
#[derive(Clone, Copy)]
struct Nokta { b: Kutu, all: Kutu, col: usize, alone: bool }
struct Sutun { b: Kutu, all: Kutu, bits: Vec<Kutu> }
/// Yüzde işareti: sol üstte ve sağ altta birer halka, arada bir çizgi.
fn percent(c: &Sutun, cap: f64) -> bool {
    let a = &c.all;
    c.bits.len() > 2 && high(a) > cap * 0.8 && wide(a) > high(a) * 0.8 && c.bits.iter().any(|b| (b.y1 as f64) < my(a) + high(a) * 0.15 && (b.x1 as f64) < mx(a) + 2.0) && c.bits.iter().any(|b| b.y0 as f64 > my(a) - high(a) * 0.15 && b.x0 as f64 > mx(a) - 2.0)
}
struct Hiza { own: Vec<Option<Nokta>>, loose: Vec<(usize, usize)>, cols: Vec<Sutun> }
/// Tesseract harfleri birbirine değen sözcükte kutuları bir harf kaydırır. Harfler, soldan sağa lekelere enlerine,
/// boylarına ve satırın altına sarkmalarına göre yeniden dağıtılır. Tutarlı bir dağılım yoksa hiçbir şey verilmez.
fn align(symbols: &[Harf], list: &[Kutu], foot: f64, cap: f64, low: f64) -> Option<Hiza> {
    let mut l = list.to_vec();
    l.sort_by_key(|b| b.x0);
    let mut cols: Vec<Sutun> = vec![];
    for b in l {
        match cols.last_mut() {
            Some(c) if (c.all.x1.min(b.x1) - c.all.x0.max(b.x0)) as f64 >= 0.5 * wide(&c.all).min(wide(&b)) => {
                c.bits.push(b);
                // Harfin üstündeki nokta gövdesinden sayılmaz.
                let (up, down) = if c.b.y1 < b.y0 { (c.b, b) } else { (b, c.b) };
                c.b = if up.y1 < down.y0 + 2 && high(&up) < cap * 0.4 && high(&down) > cap * 0.4 { down } else { join(&[c.b, b]) };
                c.all = join(&[c.all, b]);
            }
            _ => cols.push(Sutun { b, all: b, bits: vec![b] })
        }
    }
    // Yüzde işaretinin halkaları çizgisinden kopuktur; ayrı sütunlara düşse de tek işarettir.
    let mut i = 0;
    while i < cols.len() {
        for k in [3, 2] {
            if i + k > cols.len() || (1..k).any(|j| cols[i + j].all.x0 > cols[i + j - 1].all.x1) { continue }
            let near = &cols[i..i + k];
            let all = join(&near.iter().map(|c| c.all).collect::<Vec<_>>());
            let one = Sutun { b: all, all, bits: near.iter().flat_map(|c| c.bits.iter().copied()).collect() };
            if one.bits.len() == 3 && wide(&all) < high(&all) * 1.5 && percent(&one, cap) { cols.splice(i..i + k, [one]); break }
        }
        i += 1;
    }
    let (n, m) = (symbols.len(), cols.len());
    if n == 0 || m == 0 { return None }
    struct Huy { w: f64, tall: bool, hang: bool, top: bool, low: bool }
    let kind: Vec<Huy> = symbols.iter().map(|s| { let t = &s.text; let (top, low) = (has(t, "tij"), has(t, "csÇŞ_JQ/")); Huy { w: span(t), top, low, tall: !top && t.chars().any(|c| c.is_uppercase() || c.is_ascii_digit() || "bdfhklß/()[]'’\"%&$?!".contains(c)), hang: !low && has(t, HANGS) } }).collect();
    let fit = |c: &Kutu, from: usize, to: usize| -> f64 {
        let k = &kind[from..to];
        let (mut w, mut tall, mut hang, mut free_top, mut free_low) = (0.0, false, false, false, false);
        for q in k { w += q.w; tall |= q.tall; hang |= q.hang; free_top |= q.top; free_low |= q.low }
        let top = foot - c.y0 as f64 > (low + cap) / 2.0;
        let deep = c.y1 as f64 > foot + cap * 0.12;
        (wide(c) / low - w).abs() / (0.4 + w * 0.4) + if top != tall && !(free_top && top) { 1.0 } else { 0.0 } + if deep != hang && !(free_low && deep) { 1.0 } else { 0.0 }
    };
    let mw = m + 1;
    let mut cost = vec![f64::INFINITY; (n + 1) * mw];
    let mut step = vec![0i8; (n + 1) * mw];
    cost[0] = 0.0;
    for i in 0..=n { for j in 0..=m {
        let now = cost[i * mw + j];
        if now == f64::INFINITY { continue }
        let mut go = |a: usize, b: usize, v: f64, k: i8| { let q = a * mw + b; if now + v < cost[q] { cost[q] = now + v; step[q] = k } };
        if i < n { go(i + 1, j, 2.5, -1) }
        if j < m { go(i, j + 1, 1.5, 0); for k in 1..=4.min(n - i) { go(i + k, j + 1, fit(&cols[j].b, i, i + k) + (k - 1) as f64 * 0.3, k as i8) } }
    } }
    if cost[n * mw + m] > n as f64 * 0.9 + 1.0 { return None }
    let (mut own, mut loose) = (vec![None; n], vec![]);
    let (mut i, mut j) = (n, m);
    while i > 0 || j > 0 {
        let k = step[i * mw + j];
        if k < 0 { i -= 1; continue }
        j -= 1;
        if k == 0 { loose.push((i, j)); continue }
        let k = k as usize;
        let c = &cols[j];
        let sum: f64 = kind[i - k..i].iter().map(|q| q.w).sum();
        let mut x = 0.0;
        for q in 0..k {
            let e = kind[i - k + q].w;
            let cut = |r: Kutu| if k == 1 { r } else { Kutu { x0: round(c.b.x0 as f64 + wide(&c.b) * x / sum), x1: round(c.b.x0 as f64 + wide(&c.b) * (x + e) / sum), ..r } };
            own[i - k + q] = Some(Nokta { b: cut(c.b), all: cut(c.all), col: j, alone: k == 1 });
            x += e;
        }
        i -= k;
    }
    Some(Hiza { own, loose, cols })
}

/// Okunacak alan: sol, üst, en, boy. Tesseract sınıra bakmaz; görüntünün dışına taşan alan başka belleği okutur, süreci çökertir.
fn area(b: Kutu, left: i32, right: i32, (w, h): (i32, i32)) -> Option<[i32; 4]> {
    let (x, y) = ((b.x0 - left).max(0), (b.y0 - 6).max(0));
    let (aw, ah) = ((b.x1 - b.x0 + 1 + left + right).min(w - x), (b.y1 - b.y0 + 13).min(h - y));
    (aw > 0 && ah > 0).then_some([x, y, aw, ah])
}
/// Tesseract ve son verilen görüntünün boyu.
struct Motor(Tess, Cell<(i32, i32)>);
impl Motor {
    fn open(langs: &str) -> R<Motor> {
        let c = CString::new(langs).unwrap();
        let t = unsafe { tess_ac(c.as_ptr()) };
        if t.is_null() { return Err(Hata::Diger("Yazı tanıma başlatılamadı.")) }
        let m = Motor(t, Cell::default());
        m.set("user_defined_dpi", "300")?;
        Ok(m)
    }
    fn set(&self, k: &str, v: &str) -> R<()> { let (k, v) = (CString::new(k).unwrap(), CString::new(v).unwrap()); if unsafe { tess_ayar(self.0, k.as_ptr(), v.as_ptr()) } { Ok(()) } else { Err(Hata::Coktu) } }
    fn load(&self, g: &[u8], w: usize, h: usize) -> R<()> { self.1.set((w as i32, h as i32)); if unsafe { tess_resim(self.0, g.as_ptr(), w as i32, h as i32) } { Ok(()) } else { Err(Hata::Coktu) } }
    fn mode(&self, m: i32) { unsafe { tess_mod(self.0, m) } }
    fn read(&self) -> R<Vec<Satir>> { let mut out: Vec<Satir> = vec![]; if unsafe { tess_oku(self.0, &mut out as *mut _ as Out, on_line, on_word, on_sign) } { Ok(out) } else { Err(Hata::Coktu) } }
}
impl Drop for Motor { fn drop(&mut self) { unsafe { tess_kapat(self.0) } } }

/// Rakamların üst simge biçimi.
pub fn superscript(t: &str) -> String { t.chars().map(|c| match c { '0'..='9' => ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'][c as usize - 48], '-' => '⁻', c => c }).collect() }
/// Ayrı satır sanılan üst simge (m²), solundaki sözcüğe eklenir.
fn attach(l: &mut Vec<crate::yerlesik::Satir>) {
    let mut i = 0;
    while i < l.len() {
        let one = (l[i].len() == 1 && len(&l[i][0].0) < 3 && digits_only(&l[i][0].0)).then(|| l[i][0].clone());
        let host = one.as_ref().and_then(|(_, b)| l.iter().enumerate().filter(|(k, _)| *k != i).find_map(|(k, q)| q.iter().position(|(t, w)| {
            letter(t) && b[0] >= w[0] + w[2] * 0.5 && b[0] - (w[0] + w[2]) < b[3] * 0.6 && b[0] - (w[0] + w[2]) > -b[2] && b[1] + b[3] < w[1] + w[3] - b[3] * 0.25 && b[1] + b[3] > w[1] - b[3] * 0.6 && b[3] < w[3] * 1.2
        }).map(|n| (k, n))));
        let (Some((t, b)), Some((k, n))) = (one, host) else { i += 1; continue };
        let (text, w) = &mut l[k][n];
        *text += &superscript(&t);
        let (x1, y1) = ((w[0] + w[2]).max(b[0] + b[2]), w[1] + w[3]);
        w[1] = w[1].min(b[1]); w[2] = x1 - w[0]; w[3] = y1 - w[1];
        l.remove(i);
    }
}
/// Rakamla biten sözcüğün sonunda satırın üstünde kalan kaç rakam var? Harfler ayrı ayrı görünmüyorsa 0.
fn raised(g: &[u8], w: usize, b: &Kutu, t: &str) -> usize {
    let tail = t.bytes().rev().take_while(u8::is_ascii_digit).count();
    let (x0, y0, x1, y1) = (b.x0.max(0) as usize, b.y0.max(0) as usize, (b.x1.max(0) as usize).min(w.saturating_sub(1)), (b.y1.max(0) as usize).min((g.len() / w.max(1)).saturating_sub(1)));
    if tail == 0 || len(t) < 2 || x1 <= x0 || y1 <= y0 { return 0 }
    // Her harfin en alt ve en üst noktası; arada boş sütun olan yer harf sınırıdır.
    let mut signs: Vec<(usize, usize)> = vec![];
    let mut open = false;
    for x in x0..=x1 {
        let ink: Vec<usize> = (y0..=y1).filter(|y| g[y * w + x] < 140).collect();
        let (Some(a), Some(z)) = (ink.first(), ink.last()) else { open = false; continue };
        if open { let s = signs.last_mut().unwrap(); *s = (s.0.min(*a), s.1.max(*z)) } else { signs.push((*a, *z)); open = true }
    }
    if signs.len() != len(t) { return 0 }
    let low = signs.iter().map(|s| s.1).max().unwrap() as f64;
    let tall = signs.iter().map(|s| s.1 - s.0).max().unwrap() as f64;
    let n = signs.iter().rev().take(tail).take_while(|s| low - s.1 as f64 > tall * 0.32 && ((s.1 - s.0) as f64) < tall * 0.75).count();
    if n < len(t) { n } else { 0 }
}
/// Satırda motorun atladığı harfler. Windows'un motoru büyük İ ve Ğ'yi kimi zaman hiç görmez: “ŞİRKET” yerine “Ş RKET” okur. Atlanan harfin mürekkebi sözcük kutularının arasında kalır.
/// Yanıt: yeniden okunacak sözcükler (ilk, son) ve yerleri.
fn gaps(g: &[u8], w: usize, l: &[(String, [f64; 4])]) -> Vec<(usize, usize, Kutu)> {
    let h = g.len() / w.max(1);
    let (top, foot) = l.iter().fold((f64::MAX, 0f64), |a, (_, b)| (a.0.min(b[1]), a.1.max(b[1] + b[3])));
    let (top, foot) = ((top.max(0.0) as usize).min(h), (foot.max(0.0) as usize).min(h));
    let tall = foot.saturating_sub(top);
    if tall < 8 || l.windows(2).any(|p| p[1].1[0] < p[0].1[0]) { return vec![] }
    // Harf arası, sözcük arasından dardır.
    let (near, edge) = ((tall as f64 * 0.2).max(2.0) as usize, (tall / 3).max(2));
    let end = |i: usize| ((l[i].1[0] + l[i].1[2]).max(0.0) as usize + 1).min(w);
    let from = |i: usize| (l[i].1[0].max(0.0) as usize).min(w);
    // Kâğıtla yazının arası; soluk ya da sararmış sayfada da tutar.
    let (mut lo, mut hi) = (255u8, 0u8);
    for y in top..foot { for v in &g[y * w + from(0)..y * w + end(l.len() - 1).max(from(0))] { lo = lo.min(*v); hi = hi.max(*v) } }
    if hi - lo.min(hi) < 60 { return vec![] }
    let dark = |x: usize, y: usize| g[y * w + x] < lo / 2 + hi / 2;
    // Aralıktaki harf boyunda parçalar. Satırın hem üstüne hem altına taşan, tablonun çizgisidir.
    let runs = |a: usize, z: usize| -> Vec<(usize, usize)> {
        let (mut out, mut open) = (vec![], None::<(usize, usize, usize)>);
        for x in a..=z {
            let col = if x < z { (top..foot).filter(|y| dark(x, *y)).fold(None, |a: Option<(usize, usize)>, y| Some((a.map_or(y, |a| a.0), y))) } else { None };
            match (col, &mut open) {
                (Some((t, b)), Some(o)) => { o.1 = o.1.min(t); o.2 = o.2.max(b) }
                (Some((t, b)), None) => open = Some((x, t, b)),
                (None, Some((x0, t, b))) => {
                    let line = top >= edge && foot + edge <= h && (*x0..x).any(|x| (top - edge..top).all(|y| dark(x, y)) && (foot..foot + edge).all(|y| dark(x, y)));
                    if x - *x0 >= (tall / 16).max(2) && (x - *x0) < tall * 2 && (*b - *t) * 2 >= tall && !line { out.push((*x0, x)) }
                    open = None
                }
                _ => {}
            }
        }
        out
    };
    let mut out: Vec<(usize, usize, Kutu)> = vec![];
    for i in 0..=l.len() {
        let a = if i > 0 { end(i - 1) } else { from(0).saturating_sub(tall * 2) };
        let z = if i < l.len() { from(i) } else { (end(i - 1) + tall * 2).min(w) };
        if a >= z { continue }
        let found = runs(a, z);
        // Sözcüğün hemen yanından başlayıp birbirini izleyen parçalar o sözcüğündür.
        let (mut right, mut left) = (a, z);
        if i > 0 { for r in &found { if r.0 - right <= near { right = r.1 } else { break } } }
        if i < l.len() { for r in found.iter().rev() { if left - r.1 <= near { left = r.0 } else { break } } }
        let (before, after) = (right > a, left < z);
        let mut add = |p: usize, q: usize, x0: usize, x1: usize| {
            let b = Kutu { x0: x0 as i32, y0: top as i32, x1: x1 as i32, y1: foot as i32 };
            match out.last_mut() { Some(o) if o.1 >= p => { o.1 = q; o.2 = join(&[o.2, b]) } _ => out.push((p, q, b)) }
        };
        if before && after && left <= right { add(i - 1, i, from(i - 1), end(i)) } else {
            if before { add(i - 1, i - 1, from(i - 1), right) }
            if after { add(i, i, left, end(i)) }
        }
    }
    out
}
/// Yeni okunan, eskisinin harflerini sırasıyla içeriyorsa yalnızca eksik harfleri ondan alır; eskiden okunmuş harf değişmez.
/// Başka bir şey okunduysa `None`. Rakam da eklenmez: yanlış sayı, eksik sayıdan kötüdür (“%18” yerine “418”).
fn fuller(old: &str, new: &[&str]) -> Option<Vec<String>> {
    let plain = |c: char| match alike(c.encode_utf8(&mut [0; 4])).chars().next().unwrap_or(c) { 'ğ' => 'g', 'ş' => 's', 'ç' => 'c', 'ö' => 'o', 'ü' => 'u', c => c };
    // Atlanan, büyük harftir; küçük harfli yerde bulunan çoğu kez resimdeki bir çizgidir.
    if new.iter().any(|w| w.chars().any(char::is_lowercase)) { return None }
    let mut left = old.chars().filter(|c| c.is_alphanumeric()).peekable();
    left.peek()?;
    let (mut added, mut last) = (0, ' ');
    let mut out = vec![];
    for w in new {
        let mut t = String::new();
        for c in w.chars() {
            if !c.is_alphanumeric() { t.push(c); continue }
            let k = plain(c);
            if let Some(o) = left.next_if(|o| plain(*o) == k) {
                // İşareti görülmemiş harf de düzelir: “G” yerine “Ğ”.
                t.push(if o.is_ascii_uppercase() && o != 'I' && !c.is_ascii() { c } else { o })
            } else {
                // Yan yana iki “ı”, çoğu kez harfin yanındaki çizgidir.
                if c.is_ascii_digit() || (k == 'i' && (last == 'i' || left.peek().is_some_and(|o| plain(*o) == 'i'))) { return None }
                t.push(c); added += 1
            }
            last = k
        }
        out.push(t)
    }
    (added > 0 && left.peek().is_none() && added <= old.chars().count()).then_some(out)
}
/// Kâğıtla yazının ortası; soluk ya da sararmış sayfada da tutar. Yazı ayırt edilmiyorsa `None`.
fn middle_tone(g: &[u8]) -> Option<u8> {
    let mut n = [0usize; 256];
    for v in g.iter().step_by(7) { n[*v as usize] += 1 }
    let all: usize = n.iter().sum();
    let at = |part: usize| { let mut c = 0; n.iter().position(|v| { c += v; c > part }).unwrap_or(255) };
    let (ink, paper) = (at(all / 200), at(all / 2));
    (paper >= ink + 60).then_some(((ink + paper) / 2) as u8)
}
/// Alandaki lekeler, soldan sağa. `but`: bakılmayacak yerler. Fotoğraf gibi karışık yerde boş döner.
fn blobs(g: &[u8], w: usize, a: Kutu, but: &[Kutu], cut: u8) -> Vec<Kutu> {
    let h = g.len() / w.max(1);
    let (x0, x1) = (a.x0.max(0), (a.x1 + 1).min(w as i32));
    let (mut all, mut up): (Vec<(usize, Kutu)>, Vec<(i32, i32, usize)>) = (vec![], vec![]);
    fn root(all: &mut [(usize, Kutu)], mut i: usize) -> usize { while all[i].0 != i { all[i].0 = all[all[i].0].0; i = all[i].0 } i }
    let mut over: Vec<(i32, i32)> = vec![];
    for y in a.y0.max(0)..(a.y1 + 1).min(h as i32) {
        over.clear();
        over.extend(but.iter().filter(|b| b.y0 <= y && y <= b.y1).map(|b| (b.x0, b.x1)));
        over.sort_unstable();
        over.push((x1, x1));
        let (row, mut from, mut now) = (&g[y as usize * w..][..w], x0, vec![]);
        for &(p, q) in &over {
            let end = p.min(x1);
            while from < end {
                let Some(n) = row[from as usize..end as usize].iter().position(|v| *v < cut) else { break };
                let s = from + n as i32;
                let e = row[s as usize..end as usize].iter().position(|v| *v >= cut).map_or(end, |n| s + n as i32);
                let (mut id, b) = (usize::MAX, Kutu { x0: s, y0: y, x1: e - 1, y1: y });
                let at = up.partition_point(|u: &(i32, i32, usize)| u.1 < s);
                for u in up[at..].iter().take_while(|u| u.0 <= e) {
                    let r = root(&mut all, u.2);
                    if id == usize::MAX { id = r; all[r].1 = join(&[all[r].1, b]) } else if r != id { all[r].0 = id; all[id].1 = join(&[all[id].1, all[r].1]) }
                }
                if id == usize::MAX { id = all.len(); all.push((id, b)) }
                now.push((s, e, id));
                from = e;
            }
            from = from.max(q + 1);
        }
        if all.len() > 60_000 { return vec![] }
        up = now;
    }
    let mut out: Vec<Kutu> = all.iter().enumerate().filter(|(i, q)| q.0 == *i && (wide(&q.1) > 1.0 || high(&q.1) > 1.0)).map(|q| q.1.1).collect();
    out.sort_unstable_by_key(|b| b.x0);
    out
}
/// Alt alta duran lekeler tek harftir: nokta ve gövdesi, yüzdenin halkaları ve çizgisi. Yanıt: harf ve en boylu lekesi.
fn signs(l: &[Kutu]) -> Vec<(Kutu, Kutu)> {
    let mut out: Vec<(Kutu, Kutu)> = vec![];
    for b in l {
        match out.last_mut() { Some(o) if b.x0 <= o.0.x1 => { o.0 = join(&[o.0, *b]); if high(b) > high(&o.1) { o.1 = *b } } _ => out.push((*b, *b)) }
    }
    out
}
/// Yüzde işareti: sol üstte ve sağ altta birer delik; sağ üst ve sol alt köşe boş. Köşeler “96”yı ayırır.
fn is_percent(g: &[u8], w: usize, b: &Kutu, cut: u8) -> bool {
    let (n, m) = (wide(b) as usize, high(b) as usize);
    if m < 10 || m > 200 || (n as f64) < m as f64 * 0.75 || n as f64 > m as f64 * 1.5 { return false }
    [cut, cut - cut / 4, cut / 2].into_iter().any(|cut| {
        let dark = |x: usize, y: usize| g[(b.y0 as usize + y) * w + b.x0 as usize + x] < cut;
        let ink = |x0: f64, x1: f64, y0: f64, y1: f64| (y0 as usize..y1 as usize).flat_map(|y| (x0 as usize..x1 as usize).map(move |x| (x, y))).filter(|q| dark(q.0, q.1)).count();
        let (p, q) = (n as f64, m as f64);
        if ink(0.0, p * 0.17, q * 0.78, q) + ink(p * 0.83, p, 0.0, q * 0.22) > n * m / 200 { return false }
        let mut seen = vec![false; n * m];
        let mut holes = vec![];
        for i in 0..n * m {
            if seen[i] || dark(i % n, i / n) { continue }
            let (mut todo, mut c, mut open) = (vec![i], Kutu { x0: i32::MAX, y0: i32::MAX, x1: 0, y1: 0 }, false);
            seen[i] = true;
            while let Some(k) = todo.pop() {
                let (x, y) = (k % n, k / n);
                c = join(&[c, Kutu { x0: x as i32, y0: y as i32, x1: x as i32, y1: y as i32 }]);
                if x == 0 || y == 0 || x + 1 == n || y + 1 == m { open = true }
                for (ok, j) in [(x > 0, k.wrapping_sub(1)), (x + 1 < n, k + 1), (y > 0, k.wrapping_sub(n)), (y + 1 < m, k + n)] { if ok && !seen[j] && !dark(j % n, j / n) { seen[j] = true; todo.push(j) } }
            }
            if !open && high(&c) >= q * 0.1 { holes.push(c) }
        }
        let [a, z] = &mut holes[..] else { return false };
        if a.x0 > z.x0 { std::mem::swap(a, z) }
        mx(a) < p * 0.42 && mx(z) > p * 0.55 && (a.y1 as f64) < q * 0.6 && z.y0 as f64 > q * 0.38 && a.y1 <= z.y0 + 1
    })
}
/// Sözcüğün hemen sağında (`right`) ya da solunda, satıra oturan başka mürekkep var mı? Varsa sözcük yarımdır: “%18” yerine “%1”. Yukarıda duran kesme işareti sayılmaz.
fn cut_short(g: &[u8], w: usize, b: &Kutu, right: bool, cut: u8) -> bool {
    let n = (high(b) * 0.42) as i32;
    let a = if right { Kutu { x0: b.x1 + 2, x1: b.x1 + n, ..*b } } else { Kutu { x0: b.x0 - n, x1: b.x0 - 2, ..*b } };
    a.x1 >= a.x0 && blobs(g, w, a, &[], cut).iter().any(|q| q.y1 as f64 > my(b))
}
/// “67'si” kimi zaman “671si” okunur: rakamla harf arasındaki 1, satırın yukarısında kalıyorsa kesme işaretidir.
fn with_quote(g: &[u8], w: usize, b: Kutu, t: &str, cut: u8) -> Option<String> {
    let mut c: Vec<char> = t.chars().collect();
    // Yalnızca sayı ve eki: “m31kg” gibi birimlere dokunulmaz.
    let at = c.iter().position(|c| c.is_lowercase())?.checked_sub(1)?;
    if at < 1 || c[at] != '1' || !c[at - 1].is_ascii_digit() || !c[..at].iter().all(|c| c.is_ascii_digit() || "%.,(".contains(*c)) || !c[at + 1..].iter().all(|c| c.is_lowercase() || ".,;)".contains(*c)) { return None }
    let l = signs(&blobs(g, w, b, &[], cut));
    let all = join(&l.iter().map(|q| q.0).collect::<Vec<_>>().get(..).filter(|l| !l.is_empty())?.to_vec());
    if l.len() != c.len() || l[at].0.y1 as f64 > my(&all) + high(&all) * 0.1 { return None }
    c[at] = '\'';
    Some(c.into_iter().collect())
}
/// “%”, motorun okuduğu sözcüğün içindeyse çoğu kez “96” ya da “0/0” olmuştur. İşaretin solunda ve sağında kalan harfler sayılır; okunan rakama dokunulmaz.
fn with_percent(g: &[u8], w: usize, b: Kutu, t: &str, cut: u8) -> Option<String> {
    if !digit(t) || t.contains('%') || !(t.contains("96") || t.contains("0/0")) { return None }
    let l = signs(&blobs(g, w, b, &[], cut));
    let at = l.iter().position(|q| is_percent(g, w, &q.0, cut))?;
    let c: Vec<char> = t.chars().collect();
    let right = l.len() - at - 1;
    if at + right >= c.len() || at + right == 0 { return None }
    let text = |l: &[char]| l.iter().collect::<String>();
    let (a, mid, z) = (text(&c[..at]), text(&c[at..c.len() - right]), text(&c[c.len() - right..]));
    (["96", "0/0"].contains(&&mid[..]) && digit(&format!("{a}{z}")) && !cut_short(g, w, &b, right > 0, cut)).then(|| format!("{a}%{z}"))
}
/// Harfin kendisi, büyüğüyle küçüğü aynı biçimde olanlar.
const TWIN: &str = "ısciouvwxzşçöüISCİOUVWXZŞÇÖÜ";
fn capital(c: char) -> char { match c { 'i' => 'İ', 'ı' => 'I', c => c.to_uppercase().next().unwrap_or(c) } }
/// Büyüğüyle küçüğü aynı biçimde olan harfleri (S, Ü, İ) motor karıştırır: “SİCİL” yerine “siciL”. Hangisi olduğu boyundan anlaşılır.
/// Yalnızca küçük sanılan büyütülür. Tersi yapılmaz: tırnaklı yazıda büyük harf, l ve b'den belirgin kısadır; “Sabit” küçük başlıyor sanılır.
/// Harfler tek tek görünmüyorsa ya da boylar kararsızsa sözcük olduğu gibi kalır.
fn by_size(g: &[u8], w: usize, l: &mut [(String, [f64; 4])], cut: u8) {
    let mixed = |c: &[char]| c.iter().any(|c| c.is_lowercase()) && c.iter().skip(1).any(|c| c.is_uppercase());
    // Yalnız bu sözcüklere bakılır: içinde büyük harf kalmış olanlar; çoğu büyük yazılmış satırda küçük kalanlar.
    let caps = l.iter().filter(|q| len(&q.0) > 2 && letter(&q.0) && !q.0.chars().any(char::is_lowercase)).count() * 2 > l.len();
    let asks = |t: &str| { let c: Vec<char> = t.chars().collect(); !digit(t) && !t.contains('/') && ((mixed(&c) && c.iter().filter(|c| c.is_alphabetic()).count() > 3) || (caps && c.len() > 1 && c.iter().all(|c| TWIN.contains(*c)) && c.iter().any(|c| c.is_lowercase()))) };
    if !l.iter().any(|q| asks(&q.0)) { return }
    // Sözcüğün harfleri: harf, tabandan gövdesinin ve noktasının üstüne uzaklık, noktası ayrı mı.
    let look = |t: &str, b: &[f64; 4]| -> Option<Vec<(char, f64, f64, bool)>> {
        let k = signs(&blobs(g, w, Kutu { x0: b[0] as i32, y0: b[1] as i32 - 1, x1: (b[0] + b[2]) as i32 + 1, y1: (b[1] + b[3]) as i32 + 1 }, &[], cut));
        if k.len() != len(t) { return None }
        let feet: Vec<f64> = k.iter().zip(t.chars()).filter(|q| q.1.is_alphanumeric() && !has(&q.1.to_string(), HANGS)).map(|q| q.0.1.y1 as f64).collect();
        let foot = if feet.is_empty() { return None } else { middle(feet) } + 1.0;
        Some(t.chars().zip(k).map(|(c, (all, own))| (c, foot - own.y0 as f64, foot - all.y0 as f64, all.y0 < own.y0)).collect())
    };
    // Boyu belli olan harfler: büyüğü küçüğüne benzemeyen büyükler ve uzun saplılar.
    let tall = |k: &[(char, f64, f64, bool)]| k.iter().filter(|q| "bdfhklğ".contains(q.0) && q.0 != 'ğ' || (q.0.is_uppercase() && !TWIN.contains(q.0) && !"ĞJQ".contains(q.0))).map(|q| q.1).collect::<Vec<_>>();
    let seen: Vec<_> = l.iter().map(|q| look(&q.0, &q.1)).collect();
    let row: Vec<f64> = seen.iter().flatten().flat_map(|k| tall(k)).collect();
    for (q, k) in l.iter_mut().zip(&seen) {
        let Some(k) = k.as_ref().filter(|_| asks(&q.0)) else { continue };
        let own = tall(k);
        let cap = middle(if !own.is_empty() { own } else if row.len() > 2 { row.clone() } else { continue });
        if cap < 9.0 { continue }
        // Noktası gövdesine yapışmış harfin boyu noktasıyla ölçülür.
        let big = |q: &(char, f64, f64, bool)| if "iöü".contains(q.0) && !q.3 { (1.14..1.5).contains(&(q.2 / cap)) } else { (0.9..1.25).contains(&(q.1 / cap)) };
        let c: Vec<char> = q.0.chars().collect();
        // Kesme işaretinden sonrası ektir, kendi başına değerlendirilir.
        let end = c.iter().position(|c| "'’".contains(*c)).unwrap_or(c.len());
        let low: Vec<_> = k[..end].iter().filter(|q| q.0.is_lowercase()).collect();
        if !low.is_empty() && low.iter().all(|q| TWIN.contains(q.0) && big(q)) {
            q.0 = c[..end].iter().zip(k).map(|(c, q)| if *c == 'ı' && (q.3 || q.2 > cap * 1.14) { 'İ' } else { capital(*c) }).chain(c[end..].iter().copied()).collect()
        }
    }
}
/// Küçük harflerin arasındaki büyük ı, aslında l'dir: “YasaI”, “değerIendirme”.
fn inner_l(t: &str) -> Option<String> {
    let mut c: Vec<char> = t.chars().collect();
    let at: Vec<usize> = (2..c.len()).filter(|&i| c[i] == 'I' && c[i - 1].is_lowercase() && c.get(i + 1).is_none_or(|n| "aeıioöuü".contains(*n))).collect();
    if at.len() != 1 || c.iter().enumerate().any(|(i, c)| !c.is_alphabetic() || (i > 0 && i != at[0] && !c.is_lowercase())) { return None }
    c[at[0]] = 'l';
    Some(c.into_iter().collect())
}
/// Görüntünün ortası çevresinde döndürür; artı açı, sağdaki noktayı aşağı indirir.
fn spin((x, y): (f64, f64), w: usize, h: usize, deg: f64) -> (f64, f64) {
    let ((s, c), (cx, cy)) = (deg.to_radians().sin_cos(), (w as f64 / 2.0, h as f64 / 2.0));
    (cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c)
}
/// Sayfanın eğimi (derece; sağa giderken aşağı inen satır artıdır). Motorun bulduğu `near` kabadır, küçük eğimi de görmez; gerçeği görüntüden ölçülür: doğru eğimde satır araları boş kalır, koyu noktalar satırlarda toplanır.
/// Yalnızca okunan sözcüklerin altına bakılır; sayfadaki resmin çizgileri eğim sanılmasın. Yanıtın ikincisi, sayfanın buna göre döndürülüp döndürülemeyeceğidir.
fn lean(g: &[u8], w: usize, h: usize, l: &[crate::yerlesik::Satir], near: f64) -> (f64, bool) {
    // Birkaç satırlık yazı sayfanın eğimini göstermez.
    if l.len() < 7 { return (near, false) }
    let f = (w.max(h) / 1000).max(1);
    let (cw, ch) = (w / f, h / f);
    if cw < 64 || ch < 64 { return (near, false) }
    let mut small = vec![0u8; cw * ch];
    for y in 0..ch { for x in 0..cw { small[y * cw + x] = ((0..f).map(|a| g[(y * f + a) * w + x * f..][..f].iter().map(|v| *v as usize).sum::<usize>()).sum::<usize>() / (f * f)) as u8 } }
    // Kâğıdın parlaklığı yer yer değişir; koyuluk, noktanın çevresindeki en açık yere göredir.
    const N: usize = 16;
    let across = cw.div_ceil(N);
    let mut light = vec![0u8; across * ch.div_ceil(N)];
    for (i, v) in small.iter().enumerate() { let l = &mut light[i / cw / N * across + i % cw / N]; *l = (*l).max(*v) }
    let mut text = vec![false; cw * ch];
    for (_, [x, y, a, b]) in l.iter().flatten() {
        let n = |v: f64| (v / f as f64) as usize + 1;
        for j in 0..=n(b * 1.6) { for i in 0..=n(*a) {
            let (px, py) = spin((x + (i * f) as f64, y - b * 0.3 + (j * f) as f64), w, h, near);
            let (px, py) = (px / f as f64, py / f as f64);
            if px >= 0.0 && py >= 0.0 && (px as usize) < cw && (py as usize) < ch { text[py as usize * cw + px as usize] = true }
        } }
    }
    let dark: Vec<(f64, f64)> = small.iter().enumerate().filter(|(i, v)| text[*i] && (**v as usize) * 4 < light[i / cw / N * across + i % cw / N] as usize * 3).map(|(i, _)| ((i % cw) as f64, (i / cw) as f64)).collect();
    if dark.len() < 500 { return (near, false) }
    let pad = cw as f64 * 0.27 + 2.0; // tan 15°
    let mut rows = vec![0i64; ch + 2 * pad as usize + 2];
    let mut score = |deg: f64| -> f64 {
        let t = deg.to_radians().tan();
        rows.fill(0);
        for (x, y) in &dark { rows[(y - t * x + pad) as usize] += 1 }
        rows.windows(2).map(|r| ((r[1] - r[0]) * (r[1] - r[0])) as f64).sum()
    };
    if near.abs() > 12.0 { return (near, true) }
    let mut best = (0.0, 0.0);
    for i in -40..=40 { let d = near + i as f64 * 0.05; let v = score(d); if v > best.1 { best = (d, v) } }
    // Birkaç satırda rastgele bir yön öne çıkabilir; belirgin değilse motorun dediği kalır.
    let tilt = if best.1 > score(near) * 1.05 { best.0 } else { near };
    // Düz sayfaya yapıştırılmış eğik bir not, sayfanın kendi yazısını eğdirmesin.
    let straight = score(0.0) > score(-0.7).max(score(0.7)) * 1.1;
    (tilt, tilt.abs() < 1.0 || !straight)
}

/// Okunan sayfa ve harfleri.
pub struct Sayfa { pub pic: Resim, pub p: Kagit, pub bars: Vec<Cizgi>, pub marks: Vec<Kutu> }
type Key = (bool, i32, i32, i32, i32, i32, i32, i32);
pub struct Okur {
    langs: String, own: Option<Option<crate::yerlesik::Motor>>, main: Motor, second: Option<Motor>, second_ready: bool,
    /// Tesseract nadiren tek bir parçayı okurken çöker. `asked`: son sorulan yer, `skip`: bu sayfada çökerten yerler.
    asked: Cell<Option<Key>>, skip: HashSet<Key>,
}
unsafe impl Send for Okur {}

impl Okur {
    pub fn new(langs: &str) -> R<Okur> { Ok(Okur { langs: langs.into(), own: None, main: Motor::open(langs)?, second: None, second_ready: false, asked: Cell::new(None), skip: HashSet::new() }) }
    /// `deskew`: eğri sayfa düzeltilsin mi. `show`: sayfayı çizer; verilen açı kadar düzeltilmiş olarak. Dönen açı sayfanın eğikliğidir.
    pub fn read(&mut self, deskew: bool, show: &mut dyn FnMut(f64) -> Result<Sayfa, Hata>) -> R<(f64, Sayfa, Vec<Dizi>)> {
        self.skip.clear();
        let mut turn = if deskew { None } else { Some(0.0) };
        let mut left = 4;
        loop {
            self.asked.set(None);
            match self.attempt(show, &mut turn) {
                Err(Hata::Coktu) if self.asked.get().is_some() && left > 0 => {
                    // Çöken motora güvenilmez: yenisi açılır ve sayfa, o parça atlanarak baştan okunur.
                    self.skip.insert(self.asked.get().unwrap());
                    self.second = None;
                    self.main = Motor::open(&self.langs)?;
                    left -= 1;
                }
                r => return r.map(|(s, l)| (turn.unwrap_or(0.0), s, l))
            }
        }
    }
    /// Sayfayı bilgisayarın kendi motoruyla okur; motor yoksa ya da okuyamadıysa `None`. Yalnızca arama katmanı için: harf harf güven bilinmez.
    /// `show`: sayfanın gri görüntüsü, eni ve boyu; görüntü hazırlığı gerekmez.
    pub fn quick(&mut self, deskew: bool, show: &mut dyn FnMut(f64) -> Result<(Vec<u8>, usize, usize), Hata>) -> R<Option<(f64, Vec<Dizi>)>> {
        let langs = &self.langs;
        let Some(m) = self.own.get_or_insert_with(|| crate::yerlesik::Motor::new(langs)) else { return Ok(None) };
        let (mut g, w, h) = show(0.0)?;
        let (mut across, mut down) = (w, h);
        let Some((mut found, mut near)) = m.read(&g, w, h) else { return Ok(None) };
        let (mut tilt, sure) = lean(&g, w, h, &found, near);
        let mut angle = 0.0;
        if deskew && sure && (0.25..=15.0).contains(&tilt.abs()) {
            angle = -tilt; // PDF'te yukarı artıdır
            let (g2, w, h) = show(angle)?;
            let Some(f) = m.read(&g2, w, h) else { return Ok(None) };
            ((found, near), g, across, down, tilt) = (f, g2, w, h, f64::NAN);
        }
        // Kutular `near` kadar düzeltilmiş gelir; kalan eğim taban çizgisindedir.
        let slope = if tilt.is_nan() { 0.0 } else { (tilt - near).to_radians().tan() };
        if near == 0.0 && let Some(cut) = middle_tone(&g) {
            for q in found.iter_mut().flatten() {
                let [x, y, w, h] = q.1;
                let b = Kutu { x0: x as i32, y0: y as i32, x1: (x + w) as i32, y1: (y + h) as i32 };
                if let Some(t) = with_percent(&g, across, b, &q.0, cut) { q.0 = t }
                if let Some(t) = with_quote(&g, across, b, &q.0, cut) { q.0 = t }
            }
            self.percents(&g, across, down, &mut found, cut)?;
            self.fill(&g, across, down, &mut found)?;
            for l in &mut found { by_size(&g, across, l, cut) }
        }
        for l in &mut found { for q in l { if let Some(t) = inner_l(&q.0) { q.0 = t } } }
        attach(&mut found);
        let lines = found.into_iter().map(|l| {
            let mut words: Vec<Sozcuk> = vec![];
            for (mut text, [x, y, w, h]) in l {
                let box_ = Kutu { x0: x as i32, y0: y as i32, x1: (x + w) as i32, y1: (y + h) as i32 };
                // “1.250” ikiye bölünüp ilk rakamı ı sanılabilir.
                if let Some(o) = words.last_mut() && ["ı", "I", "l", "i", "1"].contains(&o.text.as_str()) && text.starts_with(['.', ',']) && digit(&text) && (box_.x0 - o.box_.x1) as f64 <= h * 0.5 {
                    o.text = format!("1{text}"); o.box_ = join(&[o.box_, box_]); continue
                }
                let up = if near == 0.0 { raised(&g, across, &box_, &text) } else { 0 };
                if up > 0 { let at = text.len() - up; text = text[..at].to_string() + &superscript(&text[at..]) }
                words.push(Sozcuk { text, conf: 90.0, box_, ..Default::default() })
            }
            let (x0, x1) = (words[0].box_.x0, words.last().unwrap().box_.x1);
            // Taban çizgisi, harfi sarkmayan sözcüklerin altından geçer.
            let foot = |w: &Sozcuk| w.box_.y1 as f64 - slope * (mx(&w.box_) - x0 as f64);
            let feet: Vec<f64> = words.iter().filter(|w| !has(&w.text, HANGS)).map(foot).collect();
            let y = if feet.is_empty() { middle(words.iter().map(|w| foot(w) - high(&w.box_) * 0.2).collect()) } else { middle(feet) };
            let mut l = Dizi { baseline: Kutu { x0, y0: y as i32, x1, y1: (y + slope * (x1 - x0) as f64) as i32 }, words };
            if near != 0.0 {
                let at = |x: f64, y: f64| spin((x, y), across, down, near);
                let (a, z) = (at(x0 as f64, l.baseline.y0 as f64), at(x1 as f64, l.baseline.y1 as f64));
                l.baseline = Kutu { x0: a.0 as i32, y0: a.1 as i32, x1: z.0 as i32, y1: z.1 as i32 };
                for w in &mut l.words { let b = w.box_; let (cx, cy) = (mx(&b), (b.y0 + b.y1) as f64 / 2.0); let p = at(cx, cy); let (dx, dy) = ((p.0 - cx) as i32, (p.1 - cy) as i32); w.box_ = Kutu { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy } }
            }
            l
        }).collect();
        Ok(Some((angle, lines)))
    }
    /// Windows'un motoru “%18” gibi yüzdelerin çoğunu hiç görmez. İşaret biçiminden bulunur, yanındaki sayıyı Tesseract okur.
    /// Sayı yalnızca motor eminse ve rakam sayısı görüntüdeki harf sayısını tutuyorsa alınır: yanlış sayı, eksik sayıdan kötüdür.
    fn percents(&mut self, g: &[u8], w: usize, h: usize, found: &mut Vec<crate::yerlesik::Satir>, cut: u8) -> R<()> {
        let frame = |b: &[f64; 4]| Kutu { x0: b[0] as i32, y0: b[1] as i32, x1: (b[0] + b[2]) as i32, y1: (b[1] + b[3]) as i32 };
        let known: Vec<Kutu> = found.iter().flatten().map(|q| frame(&q.1)).collect();
        let l = blobs(g, w, Kutu { x0: 0, y0: 0, x1: w as i32 - 1, y1: h as i32 - 1 }, &known, cut);
        let wide_most = l.iter().map(|b| b.x1 - b.x0).filter(|n| *n < 300).max().unwrap_or(0);
        // Lekenin yakınındakiler; liste soldan sağa sıralıdır.
        let near = |x0: i32, x1: i32| l[l.partition_point(|b| b.x0 < x0 - wide_most)..].iter().take_while(move |b| b.x0 <= x1).filter(move |b| b.x1 >= x0 && b.x1 - b.x0 < 300);
        let mut marks: Vec<Kutu> = vec![];
        for b in l.iter().filter(|b| (10.0..=200.0).contains(&high(b)) && wide(b) <= high(b) * 1.5) {
            let pad = (high(b) * 0.15) as i32;
            let all = join(&near(b.x0, b.x1).filter(|q| q.y0 >= b.y0 - pad && q.y1 <= b.y1 + pad).copied().collect::<Vec<_>>());
            if !marks.contains(&all) && is_percent(g, w, &all, cut) { marks.push(all) }
        }
        if marks.is_empty() || marks.len() > 200 { return Ok(()) }
        self.skip.clear();
        let mut ready = false;
        for m in marks {
            let tall = high(&m);
            let (gap, more) = ((tall * 0.38) as i32, (tall * 0.5) as i32);
            let level = |b: &Kutu| b.y0 as f64 >= m.y0 as f64 - tall * 0.3 && b.y1 as f64 <= m.y1 as f64 + tall * 0.4;
            // İşaretin yanında, okunmuş bir sayı varsa işaret ona eklenir.
            let side = found.iter_mut().flatten().find_map(|q| { let b = frame(&q.1); if my(&m) < b.y0 as f64 || my(&m) > b.y1 as f64 || high(&b) > tall * 1.6 || q.0.contains('%') { return None }
                let after = (b.x0 - m.x1).abs() <= gap && q.0.starts_with(|c: char| c.is_ascii_digit());
                let before = (m.x0 - b.x1).abs() <= gap && q.0.ends_with(|c: char| c.is_ascii_digit());
                // Sayının öbür ucunda okunmamış bir şey varsa sayı yarımdır.
                ((after || before) && !cut_short(g, w, &b, after, cut)).then_some((q, b, after)) });
            if let Some((q, b, after)) = side {
                q.0 = if after { format!("%{}", q.0) } else { format!("{}%", q.0) };
                let b = join(&[b, m]);
                q.1 = [b.x0 as f64, b.y0 as f64, (b.x1 - b.x0) as f64, (b.y1 - b.y0) as f64];
                continue
            }
            let (mut right, mut left) = (vec![m], vec![m]);
            loop { let end = join(&right); let Some(b) = near(end.x1 + 1, end.x1 + gap).filter(|b| b.x0 > end.x1 && level(b)).min_by_key(|b| b.x0) else { break }; right.push(*b); if right.len() > 14 { break } }
            loop { let end = join(&left); let Some(b) = near(end.x0 - gap, end.x0 - 1).filter(|b| b.x1 < end.x0 && level(b)).max_by_key(|b| b.x1) else { break }; left.push(*b); if left.len() > 14 { break } }
            let mut said = [String::new(), String::new()];
            // Sayının hemen ötesinde başka bir şey varsa sayı yarım kalmış olabilir: “%18” yerine “%1”.
            let (from, to) = (join(&left).x0, join(&right).x1);
            let tight = |b: &Kutu| level(b) && ((b.x0 > to && b.x0 - to < more) || (b.x1 < from && from - b.x1 < more));
            let mut good = right.len() + left.len() > 2 && !near(from - more, to + more).any(tight) && !cut_short(g, w, &join(&right), true, cut) && !cut_short(g, w, &join(&left), false, cut);
            for (i, side) in [&mut left, &mut right].into_iter().enumerate() {
                if side.len() == 1 || !good { continue }
                side.remove(0);
                side.sort_unstable_by_key(|b| b.x0);
                let b = join(side);
                // Pay, yüzde işaretine değmez.
                let space = (if i == 0 { m.x0 - b.x1 } else { b.x0 - m.x1 } - 1).clamp(0, 4);
                let r = if ready { Ok(()) } else { self.main.load(g, w, h) }.and_then(|_| self.look(false, b, ROW, if i == 0 { 4 } else { space }, if i == 0 { space } else { 4 }));
                ready = true;
                let Ok(r) = r else { self.main = Motor::open(&self.langs)?; return Ok(()) };
                let r: Vec<_> = r.into_iter().flat_map(|l| l.words).filter(|q| !q.text.trim().is_empty()).collect();
                let t: String = r.iter().map(|q| q.text.trim()).collect();
                let t = with_quote(g, w, b, &t, cut).unwrap_or(t);
                let core = t.trim_matches(['(', ')', '.', ',', ';', ':']);
                let number = core.split(['\'', '’']).next().unwrap_or("");
                good = r.iter().all(|q| q.conf >= SURE) && len(&t) == signs(side).len() && digit(number) && number.chars().all(|c| c.is_ascii_digit() || ".,".contains(c)) && if i == 0 { number.len() == core.len() && t.ends_with(|c: char| c.is_ascii_digit()) } else { t.starts_with(|c: char| c.is_ascii_digit()) };
                let other = self.ask_own(g, w, b, &t);
                good = good && other == t;
                said[i] = t;
            }
            if !good { continue }
            let all = join(&[m, join(&left), join(&right)]);
            let word = (format!("{}%{}", said[0], said[1]), [all.x0 as f64, all.y0 as f64, (all.x1 - all.x0) as f64, (all.y1 - all.y0) as f64]);
            // Aynı hizadaki en yakın satıra girer; yoksa kendi satırıdır.
            let away = |l: &crate::yerlesik::Satir| l.iter().map(|q| { let b = frame(&q.1); if my(&all) < b.y0 as f64 || my(&all) > b.y1 as f64 || high(&b) > tall * 2.5 { i32::MAX } else { (b.x0 - all.x1).max(all.x0 - b.x1) } }).min().unwrap_or(i32::MAX);
            match found.iter_mut().min_by_key(|l| away(l)).filter(|l| (away(l) as f64) < tall * 3.0) {
                Some(l) => { let at = l.iter().position(|q| q.1[0] > word.1[0]).unwrap_or(l.len()); l.insert(at, word) }
                None => { let at = found.iter().position(|l| l[0].1[1] > all.y1 as f64).unwrap_or(found.len()); found.insert(at, vec![word]) }
            }
        }
        if ready { self.main.load(&[255; 64], 8, 8)? }
        Ok(())
    }
    /// Yeri, çevresi boş bir kâğıtta tek başına bilgisayarın kendi motoruna sorar. Kısa sayıyı görsün diye üç kez yan yana konur; üçü de aynı okunmalıdır.
    fn ask_own(&self, g: &[u8], w: usize, b: Kutu, t: &str) -> String {
        let Some(Some(m)) = &self.own else { return String::new() };
        let (n, tall) = (wide(&b) as usize, high(&b) as usize);
        let (edge, step) = (tall * 2, n + tall);
        let (sw, sh) = (edge * 2 + step * 3, tall + edge * 2);
        let mut s = vec![255u8; sw * sh];
        for y in 0..tall { for k in 0..3 { s[(edge + y) * sw + edge + k * step..][..n].copy_from_slice(&g[(b.y0 as usize + y) * w + b.x0 as usize..][..n]) } }
        let Some((l, _)) = m.read(&s, sw, sh) else { return String::new() };
        let q: Vec<String> = l.into_iter().flatten().map(|q| q.0).collect();
        if q.len() == 3 && q[0] == q[1] && q[1] == q[2] { q[0].clone() } else if len(t) == 1 && q.concat() == t.repeat(3) { t.into() } else { format!("?{}", q.join(" ")) }
    }
    /// Atlanmış harfi olan yerleri Tesseract'a okutur.
    fn fill(&mut self, g: &[u8], w: usize, h: usize, found: &mut [crate::yerlesik::Satir]) -> R<()> {
        let (mut ready, mut left) = (false, 80);
        self.skip.clear();
        for l in found.iter_mut() {
            for (a, z, b) in gaps(g, w, l).into_iter().rev() {
                let (big, small) = l[a..=z].iter().flat_map(|q| q.0.chars()).fold((0, 0), |n, c| (n.0 + c.is_uppercase() as usize, n.1 + c.is_lowercase() as usize));
                if left == 0 || big <= small { continue }
                left -= 1;
                let r = if ready { Ok(()) } else { self.main.load(g, w, h) }.and_then(|_| self.look(false, b, ROW, 4, 4));
                ready = true;
                // Çöken motor yenilenir; bu sayfada başka yere bakılmaz, okunmuş olan kalır.
                let Ok(r) = r else { self.main = Motor::open(&self.langs)?; return Ok(()) };
                let new: Vec<_> = r.into_iter().flat_map(|l| l.words).filter(|q| !q.text.trim().is_empty()).collect();
                let was = l[a..=z].iter().map(|q| &q.0[..]).collect::<Vec<_>>().concat();
                let text = fuller(&was, &new.iter().map(|q| &q.text[..]).collect::<Vec<_>>());
                let Some(text) = text.filter(|_| new.iter().all(|q| q.conf >= 90.0)) else { continue };
                l.splice(a..=z, text.into_iter().zip(new).map(|(t, q)| { let b = q.bbox; (t, [b.x0 as f64, b.y0 as f64, (b.x1 - b.x0) as f64, (b.y1 - b.y0) as f64]) }));
            }
        }
        // Görüntü, sonraki sayfa hazırlanırken durmasın.
        if ready { self.main.load(&[255; 64], 8, 8)? }
        Ok(())
    }
    fn attempt(&mut self, show: &mut dyn FnMut(f64) -> Result<Sayfa, Hata>, turn: &mut Option<f64>) -> R<(Sayfa, Vec<Dizi>)> {
        // Önceki sayfanın görüntüleri, yenisi hazırlanırken durmasın.
        for m in [Some(&self.main), self.second.as_ref()].into_iter().flatten() { m.load(&[255; 64], 8, 8)? }
        let mut s = show(turn.unwrap_or(0.0))?;
        self.second_ready = false;
        // Boş sayfada okunacak bir şey yoktur.
        if s.p.gray.iter().filter(|&&g| g < INK).take(60).count() < 60 { return Ok((s, vec![])) }
        self.main.load(&s.p.gray, s.p.w, s.p.h)?;
        self.main.mode(PAGE);
        if turn.is_none() {
            let mut slope = 0.0;
            if !unsafe { tess_egim(self.main.0, &mut slope) } { return Err(Hata::Coktu) }
            let mut angle = slope.atan() * 180.0 / std::f64::consts::PI;
            if !angle.is_finite() || !(0.25..=15.0).contains(&angle.abs()) { angle = 0.0 }
            *turn = Some(angle);
            if angle != 0.0 { s = show(angle)?; self.main.load(&s.p.gray, s.p.w, s.p.h)? }
        }
        let found = self.main.read()?;
        let known: Vec<Kutu> = found.iter().flat_map(|l| l.words.iter().map(|w| w.bbox)).collect();
        let mut rule = None;
        let mut lines = vec![];
        for l in found { let l = self.refine(l, &s, &mut rule)?; if !l.words.is_empty() { lines.push(l) } }
        for l in self.missed(&known, &s, rule.as_ref())? { if !l.words.is_empty() { lines.push(l) } }
        self.digits(&s.p, &mut lines)?;
        Ok((s, lines))
    }

    /// Verilen yeri tek başına okur. `left` ve `right`, komşu harfler görünmesin diye bırakılan paydır.
    fn look(&self, tur: bool, b: Kutu, mode: i32, left: i32, right: i32) -> R<Vec<Satir>> {
        let key = (tur, mode, left, right, b.x0, b.y0, b.x1, b.y1);
        self.asked.set(Some(key));
        if self.skip.contains(&key) { return Ok(vec![]) }
        if DENEME.load(Relaxed) > 0 && DENEME.fetch_sub(1, Relaxed) > 0 { return Err(Hata::Coktu) }
        let m = if tur { self.second.as_ref().unwrap() } else { &self.main };
        let Some([x, y, w, h]) = area(b, left, right, m.1.get()) else { return Ok(vec![]) };
        m.mode(mode);
        unsafe { tess_alan(m.0, x, y, w, h) }
        m.read()
    }
    fn look_mended(&self, b: Kutu, mode: i32, left: i32, right: i32, s: &Sayfa, rule: Option<&Olcu>) -> R<Vec<Satir>> {
        let mut out = self.look(false, b, mode, left, right)?;
        if let Some(r) = rule { for l in &mut out { for w in &mut l.words { self.mend(w, s, r) } } }
        Ok(out)
    }

    /// İki dil birlikte okunurken İngilizce, Türkçe harfin işaretini görmezden gelip sözcüğü yine de güvenle okur (“göre” yerine “gore”).
    /// Harfin üstünde nokta, altında çengel olup olmadığına görüntüden bakılır. Artı ve ayraçlar da biçiminden tanınır.
    fn mend(&self, w: &mut Bulunan, s: &Sayfa, rule: &Olcu) {
        let (p, marks) = (&s.p, &s.marks);
        let (cap, low) = (rule.cap, rule.low);
        let wb = w.bbox;
        let reach: Vec<Kutu> = marks.iter().filter(|b| b.x1 >= wb.x0 - 2 && b.x0 <= wb.x1 + 2 && b.y1 as f64 >= wb.y0 as f64 - cap * 0.5 && b.y0 as f64 <= wb.y1 as f64 + cap * 0.3).copied().collect();
        let mut inside: Vec<Kutu> = reach.iter().filter(|b| holds(&wb, b, 2.0)).copied().collect();
        let feet: Vec<f64> = inside.iter().filter(|b| high(b) > cap * 0.45).map(|b| b.y1 as f64).collect();
        let guess = rule.foot(mx(&wb));
        let foot0 = if feet.len() > 2 && feet.iter().filter(|y| (*y - guess).abs() < cap * 0.15).count() * 2 < feet.len() { middle(feet) } else { guess };
        let small = if low != 0.0 { low } else { cap * 0.68 };
        let Some(mut found) = align(&w.symbols, &inside, foot0, cap, small) else { return };
        // Kutusu kaymış sözcüğün ilk ya da son harfi dışarıda kalmış olabilir.
        for first in [true, false] {
            if (if first { &found.own[0] } else { found.own.last().unwrap() }).is_some() { continue }
            let edge = if first { inside.iter().map(|b| b.x0).min() } else { inside.iter().map(|b| b.x1).max() }.unwrap() as f64;
            let more = marks.iter().find(|b| high(b) > cap * 0.4 && (b.y1.min(wb.y1) - b.y0.max(wb.y0)) as f64 > high(b) * 0.7 && (if first { (b.x1 as f64) < edge + 2.0 && edge - (b.x1 as f64) < cap * 0.25 } else { b.x0 as f64 > edge - 2.0 && b.x0 as f64 - edge < cap * 0.25 }) && !inside.contains(b)).copied();
            let Some(more) = more else { continue };
            inside.push(more);
            let lost = |h: &Hiza| h.own.iter().filter(|o| o.is_none()).count();
            match align(&w.symbols, &inside, foot0, cap, small) { Some(n) if lost(&n) < lost(&found) => found = n, _ => { inside.pop(); } }
        }
        let Hiza { own, loose, cols } = found;
        // Karşılığı görüntüde olmayan harf uydurulmuş, harfi olmayan leke atlanmıştır; sözcük yeniden okunur.
        let left: Vec<usize> = loose.iter().map(|l| l.1).filter(|&c| high(&cols[c].all) > cap * 0.45).collect();
        if own.iter().any(|o| o.is_none()) || left.iter().any(|&c| !percent(&cols[c], cap)) { w.conf = w.conf.min(SURE - 1.0) }
        for (s, o) in w.symbols.iter_mut().zip(&own) { if let Some(o) = o { s.bbox = o.all } }
        // Tesseract'ın sözcük kutusu da kayabilir; kenarda kalan harf silinmeyip iki kez görünürdü.
        if own[0].is_some() && own.last().unwrap().is_some() { w.bbox = join(&own.iter().flatten().map(|o| o.all).chain(left.iter().map(|&c| cols[c].all)).collect::<Vec<_>>()) }
        let flat: Vec<f64> = w.symbols.iter().zip(&own).filter_map(|(s, o)| o.filter(|o| o.alone && high(&o.b) > cap * 0.45 && letter(&s.text) && !has(&s.text, HANGS)).map(|o| o.b.y1 as f64)).collect();
        let foot = if flat.len() > 1 { middle(flat) } else { foot0 };
        let mut changed = false;
        let tur = self.langs.contains("tur");
        for i in 0..w.symbols.len() {
            let twin = has(&w.symbols[i].text, "-–—'’\"”") && i > 0 && has(&w.symbols[i - 1].text, "-–—'’\"”");
            let Some(Nokta { b, col, alone, .. }) = own[i] else { if twin { w.symbols[i].text.clear(); changed = true } continue };
            let sb = w.symbols[i].bbox;
            let mut t = w.symbols[i].text.clone();
            if has(&t, "4+t*†") && high(&b) > cap * 0.4 && p.cross(&b) { t = "+".into() }
            // Yüzde işareti iki halka ve bir çizgidir.
            if digit(&t) && alone && percent(&cols[col], cap) { t = "%".into() }
            if has(&t, "°*\"”®") && high(&b) < cap * 0.56 && wide(&b) < high(&b) * 0.7 { t = "’".into() }
            // Yan yana iki romen rakamı H sanılır.
            if t == "H" && alone && wide(&b) < high(&b) * 0.55 { t = "I".repeat(1 + loose.iter().filter(|l| (l.0 == i || l.0 == i + 1) && high(&cols[l.1].all) > cap * 0.85 && wide(&cols[l.1].all) < high(&cols[l.1].all) * 0.55).count()) }
            // Tek çizgi ya da kesme işareti iki ayrı işaret diye okunmuşsa biri atılır.
            if twin && !alone && own[i - 1].is_some_and(|o| o.col == col) { t.clear() }
            if has(&t, "-–—") && alone && high(&b) < cap * 0.25 { t = if wide(&b) > cap * 1.15 { "—" } else if wide(&b) > cap * 0.62 { "–" } else { "-" }.into() }
            if has(&t, "([") && high(&b) > cap && wide(&b) < high(&b) * 0.5 { t = if p.square(&b, true) { "[" } else { "(" }.into() }
            if has(&t, ")]") && high(&b) > cap && wide(&b) < high(&b) * 0.5 { t = if p.square(&b, false) { "]" } else { ")" }.into() }
            if tur {
                let tall = foot - b.y0 as f64;
                let above = |q: &Kutu, k: f64| q.y1 < b.y0 + 2 && ((b.y0 - q.y1) as f64) < k * cap;
                let over: Vec<&Kutu> = reach.iter().filter(|q| **q != b && high(q) < 0.45 * cap && mx(q) > b.x0 as f64 - 1.0 && mx(q) < b.x1 as f64 + 1.0 && above(q, 0.35)).collect();
                let deep = b.y1 as f64 - foot;
                let hook = deep > cap * 0.12 && deep < cap * 0.45 && (alone || !w.symbols.iter().zip(&own).any(|(s, o)| o.is_some_and(|o| o.col == col) && has(&s.text, "gjpqyçşğ,;()_")));
                let turn = |t: &str, m: &[(&str, &str)]| m.iter().find(|x| x.0 == t).map_or(t.to_string(), |x| x.1.to_string());
                if hook && has(&t, "cCsS") && wide(&b) < if has(&t, "cs") { if low != 0.0 { low } else { cap * 0.7 } } else { cap } * 1.1 && !p.under(b, foot, cap) { t = turn(&t, &[("c", "ç"), ("C", "Ç"), ("s", "ş"), ("S", "Ş")]) }
                else if has(&t, "ouOU") && (over.len() == 2 || (over.len() == 1 && wide(over[0]) > 2.2 * high(over[0]) && wide(over[0]) > 0.45 * wide(&b))) { t = turn(&t, &[("o", "ö"), ("O", "Ö"), ("u", "ü"), ("U", "Ü")]) }
                else if has(&t, "gG") && over.len() == 1 && wide(over[0]) > 0.3 * wide(&b) { t = if t == "g" { "ğ" } else { "Ğ" }.into() }
                else if t == "i" && alone && !p.dotted(&b, cap) && low != 0.0 && tall > low * 0.8 && tall < low * 1.12 && low < cap * 0.85 && !reach.iter().any(|q| *q != b && high(q) < 0.35 * cap && above(q, 0.5) && q.x1 > b.x0.min(sb.x0) - 3 && q.x0 < b.x1.max(sb.x1) + 3) { t = "ı".into() }
                else if t == "ı" && alone && (if over.len() == 1 { wide(over[0]) < 1.6 * high(over[0]) } else { over.is_empty() && tall < cap * 0.85 && p.dotted(&b, cap) }) { t = "i".into() }
                else if t == "I" && over.len() == 1 && tall > cap * 0.8 && wide(over[0]) < 1.6 * high(over[0]) { t = "İ".into() }
            }
            // Bitişik okunan “I.” büyük L sanılır; noktası ayrı bir lekedir.
            if t == "L" && wide(&b) < high(&b) * 0.55 && reach.iter().any(|q| q.x0 > b.x1 && (q.x1 as f64) < (b.x1 as f64 + cap * 0.45).min(w.symbols.get(i + 1).map_or(f64::INFINITY, |s| s.bbox.x0 as f64)) && high(q) < 0.25 * cap && foot - (q.y1 as f64) < 0.1 * cap) { t = "I.".into() }
            if t != w.symbols[i].text { w.symbols[i].text = t; changed = true }
        }
        // Atlanan ondalık virgülü ve yüzde işareti yerine konur (soldan sağa sıra bozulmasın diye sondan başlanır).
        for &(at, c) in &loose {
            let c = &cols[c];
            let t = if percent(c, cap) { "%" } else if at > 0 && at < w.symbols.len() && digit(&w.symbols[at - 1].text) && digit(&w.symbols[at].text) && wide(&c.all) < cap * 0.3 && high(&c.all) < cap * 0.5 && foot - (c.all.y0 as f64) < cap * 0.25 { if c.all.y1 as f64 > foot + cap * 0.06 { "," } else { "." } } else { continue };
            w.symbols.insert(at, Harf { text: t.into(), bbox: c.all, conf: 90.0 }); changed = true;
        }
        // Bütün harfleri kesin okunan sözcük (K-10Fe’de, %34’tür), sözlükte olmadığı için düşük puan alır.
        if w.symbols.iter().all(|s| s.conf > 93.0) { w.conf = w.conf.max(SURE) }
        if !changed { return }
        w.text = w.symbols.iter().map(|s| s.text.as_str()).collect();
        if w.symbols.iter().all(|s| s.conf > 88.0) { w.conf = w.conf.max(SURE) }
    }

    /// Bir satırdaki emin olunamayan sözcükleri yeniden okur, üst simgeleri ayırır.
    fn refine(&mut self, mut l: Satir, s: &Sayfa, keep: &mut Option<Olcu>) -> R<Dizi> {
        let (p, marks) = (&s.p, &s.marks);
        let blobs_of = |l: &Satir| -> Vec<Vec<Kutu>> { l.words.iter().map(|w| { let mut v: Vec<Kutu> = marks.iter().filter(|b| holds(&w.bbox, b, 2.0)).copied().collect(); v.sort_by_key(|b| b.x0); v }).collect() };
        let mut own = blobs_of(&l);
        let mut tall: Vec<f64> = own.iter().flatten().map(high).collect();
        tall.sort_by(f64::total_cmp);
        let symbols: Vec<(&Harf, f64)> = l.words.iter().zip(&own).flat_map(|(w, o)| w.symbols.iter().filter_map(move |s| o.iter().find(|q| holds(&s.bbox, q, 0.0) && wide(q) < wide(&s.bbox) * 1.6).map(|b| (s, high(b))))).collect();
        let sizes = |like: &dyn Fn(char) -> bool| -> Vec<f64> { symbols.iter().filter(|(s, _)| s.conf > 90.0 && s.text.chars().any(like)).map(|x| x.1).collect() };
        // Satırda uzun harf azsa boy, harflerin çoğundan değil büyük harf ve uzunlardan okunur.
        let large = sizes(&|c| c.is_ascii_uppercase() && !"IJQ".contains(c) || "bdhkl".contains(c) || c.is_ascii_digit());
        let most = tall.get((tall.len() as f64 * 0.75) as usize).copied().unwrap_or(0.0);
        let cap = if large.len() > 2 { middle(large).max(most * 0.9) } else { most };
        let small: Vec<f64> = sizes(&|c| "acemnorsuvxzı".contains(c)).into_iter().filter(|&h| h > cap * 0.4).collect();
        let b = l.baseline;
        let rule = Olcu { x0: b.x0 as f64, y0: b.y0 as f64, slope: if b.x1 > b.x0 { (b.y1 - b.y0) as f64 / (b.x1 - b.x0) as f64 } else { 0.0 }, cap, low: if small.len() > 2 { middle(small) } else { 0.0 } };
        *keep = Some(rule);
        if cap != 0.0 { for w in &mut l.words { self.mend(w, s, &rule) } own = blobs_of(&l) }
        let mut out: Vec<Sozcuk> = vec![];
        let mut last: Option<Kutu> = None;
        for (w, mut list) in l.words.iter_mut().zip(own) {
            let as_is = Sozcuk { text: w.text.trim().into(), conf: w.conf, box_: w.bbox, ..Default::default() };
            if list.is_empty() || cap == 0.0 { if !as_is.text.is_empty() { out.push(as_is) } continue }
            // Yan yana iki sütun tek satır sanılmışsa taban çizgisi şaşar; sözcüğün kendi harflerine bakılır.
            fn said(w: &Bulunan, b: &Kutu) -> Option<usize> { w.symbols.iter().position(|s| holds(&s.bbox, b, 0.0)) }
            let stands = |w: &Bulunan, b: &Kutu| high(b) > cap * 0.45 && !said(w, b).is_some_and(|i| has(&w.symbols[i].text, HANGS));
            let feet: Vec<f64> = list.iter().filter(|b| stands(w, b)).map(|b| b.y1 as f64).collect();
            let (many, usual) = (feet.len() > 2, if feet.is_empty() { 0.0 } else { middle(feet) });
            let at = rule.foot(mx(&w.bbox));
            let foot = if many && (usual - at).abs() > cap * 0.2 { usual } else { at };
            // Harfine değen üst simge ayrı parça değildir; soru işareti, yıldız gibi okunmuşsa yeri görüntüden ayrılır.
            for s in w.symbols.iter().skip(1) {
                if !has(&s.text, ODD) { continue }
                let Some(at) = list.iter().position(|b| (b.x0 as f64) < s.bbox.x0 as f64 - cap * 0.2 && b.x1 as f64 >= mx(&s.bbox)) else { continue };
                let Some(top) = p.inked(Kutu { x0: s.bbox.x0, y0: w.bbox.y0, x1: s.bbox.x1.min(list[at].x1), y1: w.bbox.y1 }) else { continue };
                if foot - (top.y1 as f64) < cap * 0.28 { continue }
                let b = list[at];
                list.splice(at..at + 1, [Kutu { x1: s.bbox.x0 - 1, ..b }, top]);
            }
            // Harfine değen alt simge de ayrılır: Bi₂.
            for i in 1..w.symbols.len() {
                let (a, s) = (&w.symbols[i - 1], &w.symbols[i]);
                if !(digit(&s.text) || has(&s.text, "sSzZ:>?")) || !letter(&a.text) || !formula(&w.symbols[..i].iter().map(|q| q.text.as_str()).collect::<String>()) { continue }
                let (am, sm) = (mx(&a.bbox), mx(&s.bbox));
                let Some(at) = list.iter().position(|b| high(b) > cap * 0.45 && wide(b) > cap * 0.45 && b.x0 as f64 <= am && b.x1 as f64 >= am && (b.x1 as f64 > sm || (has(&a.text, "iılt") && wide(b) > cap * 0.6))) else { continue };
                let b = list[at];
                // Kesim yeri, birleşme noktasındaki en az mürekkepli sütundur.
                let (mut cut, mut least) = (0, i32::MAX);
                let mut x = b.x0 + round(wide(&b) * 0.2);
                while (x as f64) < b.x1 as f64 - wide(&b) * 0.25 { let n: i32 = (b.y0..=b.y1).map(|y| 255 - p.at(x, y) as i32).sum(); if n < least { (cut, least) = (x, n) } x += 1 }
                let (Some(left), Some(right)) = (p.inked(Kutu { x1: cut - 1, ..b }), p.inked(Kutu { x0: cut, ..b })) else { continue };
                if high(&right) > cap * 0.72 || high(&left) < high(&right) { continue }
                list.splice(at..at + 1, [left, right]);
                w.symbols[i - 1].bbox.x1 = cut - 1;
                let sx = w.symbols[i].bbox.x0;
                if sx > right.x1 { if let Some(n) = w.symbols.get_mut(i + 1) { n.bbox.x0 = sx } }
                w.symbols[i].bbox = right;
                list.sort_by_key(|b| b.x0);
            }
            let w = &*w;
            let mut lows: HashSet<usize> = HashSet::new();
            let mut kinds: Vec<Tur> = Vec::with_capacity(list.len());
            for (i, b) in list.iter().enumerate() {
                let lift = foot - b.y1 as f64;
                let id = said(w, b);
                let s = id.map(|i| &w.symbols[i]);
                let plain = |t: &str| t.chars().any(|c| c.is_alphabetic() && !"sSzZ".contains(c));
                let before = if i > 0 { Some(list[i - 1]) } else { last };
                kinds.push('k: {
                    let Some(before) = before else { break 'k Tur::Yazi };
                    if (b.x0 - before.x1) as f64 > cap * 0.45 || s.is_some_and(|s| s.conf > 90.0 && plain(&s.text)) || list.iter().enumerate().any(|(k, q)| k != i && (q.x1.min(b.x1) - q.x0.max(b.x0)) as f64 > wide(b) * 0.3) { break 'k Tur::Yazi }
                    // Çarpma noktası: iki harfin arasında, satırın ortasında duran küçük leke.
                    // Yüksekliği yanındaki, tabana oturan harflere göre ölçülür; satırın tabanı şaşmışsa nokta çarpma sanılmasın.
                    let beside = list.iter().enumerate().filter(|(k, q)| *k != i && stands(w, q)).min_by_key(|(_, q)| (q.x0 - b.x0).abs());
                    let up = beside.map_or(0.0, |(_, q)| (q.y1 - b.y1) as f64);
                    let next = list.get(i + 1).map(|n| (n, said(w, n).map(|k| &w.symbols[k])));
                    if i > 0 && next.is_some_and(|(_, s)| !s.is_some_and(|s| s.text.starts_with([')', ']', '}', '.', ',', ';', ':']))) && high(b) < cap * 0.3 && high(b) > cap * 0.07 && (wide(b) - high(b)).abs() < cap * 0.1 && up > cap * 0.2 && up < cap * 0.6 { break 'k Tur::Nokta }
                    let rise = foot - b.y0 as f64;
                    // Alt simge: tabana oturan ya da altına inen, küçük harften alçak, simge olabilecek işaret. Rakam olup olmadığına sonra bakılır.
                    if high(b) > cap * 0.36 && high(b) < cap * 0.72 && wide(b) < high(b) * 1.05 && lift < cap * 0.08 && rise < cap * 0.7 && rise > cap * 0.36 && s.is_none_or(|s| s.conf < 90.0 || s.text.chars().any(|c| !c.is_alphabetic() || "sSzZ".contains(c))) && !(high(b) < cap * 0.42 && s.is_some_and(|s| has(&s.text, ".,:;'’\"”"))) && ((b.x0 - before.x1) as f64) < cap * 0.25 {
                        let head: String = w.symbols[..id.unwrap_or(0)].iter().enumerate().map(|(k, q)| if lows.contains(&k) { "2" } else { q.text.as_str() }).collect::<String>().replace('0', "O");
                        if (lift < -cap * 0.1 || formula(&head) || head.ends_with([')', ']'])) && !next.is_some_and(|(n, s)| s.is_some_and(|s| s.text.chars().any(char::is_lowercase) && s.conf > 95.0 && !s.text.contains('s')) && ((n.x0 - b.x1) as f64) < cap * 0.1) { if let Some(i) = id { lows.insert(i); } break 'k Tur::Alt }
                    }
                    // Üst simge: satırdan yukarıda duran, önünde bitişik harf olan küçük işaret.
                    if lift > cap * 0.28 && lift < cap && rise > cap * 0.8 && high(b) > cap * 0.36 && high(b) < cap * 0.85 && wide(b) < high(b) * 0.85 && !(s.is_some_and(|s| has(&s.text, "'’‘\"“”`,")) && high(b) < cap * 0.5) { Tur::Ust } else { Tur::Yazi }
                });
            }
            // Üssün eksi işareti de üsle birlikte yükselir.
            for i in 1..list.len() { let b = &list[i]; if i + 1 < list.len() && kinds[i + 1] == Tur::Ust && kinds[i] == Tur::Yazi && wide(b) > high(b) * 2.0 && foot - b.y1 as f64 > cap * 0.4 && ((list[i + 1].x0 - b.x1) as f64) < cap * 0.3 { kinds[i] = Tur::Ust } }
            struct Kosu { kind: Tur, list: Vec<Kutu>, b: Kutu }
            let mut runs: Vec<Kosu> = vec![];
            for (b, k) in list.iter().zip(&kinds) { match runs.last_mut() { Some(r) if r.kind == *k => { r.list.push(*b); r.b = join(&[r.b, *b]) } _ => runs.push(Kosu { kind: *k, list: vec![*b], b: *b }) } }
            let mut conf: Vec<f64> = w.symbols.iter().map(|s| s.conf).collect();
            for (i, r) in runs.iter().enumerate() {
                let b = r.b;
                let glue = i > 0 || (r.kind == Tur::Ust && !out.is_empty());
                match r.kind {
                    Tur::Alt => { let ids: Vec<usize> = r.list.iter().filter_map(|b| said(w, b)).collect(); out.push(Sozcuk { was: w.symbols.iter().enumerate().filter(|(k, _)| ids.contains(k)).map(|x| x.1.text.as_str()).collect(), box_: b, low: true, glue, ..Default::default() }); continue }
                    Tur::Nokta => { out.push(Sozcuk { text: "·".into(), conf: 95.0, box_: b, glue, ..Default::default() }); continue }
                    Tur::Ust => { out.push(Sozcuk { box_: b, up: true, glue, ..Default::default() }); continue }
                    Tur::Yazi => {}
                }
                let next = runs.get(i + 1);
                let before = i.checked_sub(1).map(|i| &runs[i]);
                let up = next.filter(|r| r.kind == Tur::Ust);
                let odd = |s: &Harf| has(&s.text, ODD) && up.is_some_and(|r| s.bbox.x1 >= r.b.x0);
                let inner: Vec<usize> = (0..w.symbols.len()).filter(|&k| { let s = &w.symbols[k]; let x = mx(&s.bbox); x >= b.x0 as f64 && x <= b.x1 as f64 && !odd(s) }).collect();
                // Üst simge, yanındaki harfi de yanlış okutmuş olabilir.
                if up.is_some() && r.list.len() < 4 && w.symbols.iter().any(odd) { for &k in &inner { conf[k] = conf[k].min(SURE - 1.0) } }
                // Simgeler sözcüğün güvenini düşürür; harfleri tek tek kesin okunmuşsa kalanı yeniden okunmaz.
                let sure = inner.iter().map(|&k| conf[k]).fold(100.0, f64::min);
                let mut now = if runs.len() > 1 { Sozcuk { text: inner.iter().map(|&k| w.symbols[k].text.as_str()).collect::<String>().trim().into(), conf: if w.conf < SURE && sure < 90.0 { w.conf.min(sure) } else { sure }, box_: b, ..Default::default() } } else { as_is.clone() };
                // Rakam alt simgeden sonra gelen yuvarlak, sıfır değil O harfidir: Fe₂O₃.
                if now.text == "0" && before.is_some_and(|r| r.kind == Tur::Alt) { now.text = "O".into() }
                // Üst simgeyle eğik çizgi birlikte soru işareti sanılır: cm²/g.
                if before.is_some_and(|r| r.kind == Tur::Ust) && now.text.strip_prefix('?').is_some_and(|t| t.starts_with(char::is_alphabetic)) { now.text.replace_range(..1, "/") }
                let left = before.map_or(6, |r| (b.x0 - r.b.x1 - 1).clamp(1, 6));
                let right = next.map_or(6, |r| (r.b.x0 - b.x1 - 1).clamp(1, 6));
                for (k, mut q) in self.again(now, &r.list, cap, left, right, s, &rule)?.into_iter().enumerate() { if !q.text.is_empty() { q.glue = k == 0 && glue; if many { q.foot = Some(usual) } out.push(q) } }
            }
            last = list.last().copied();
        }
        // Alt tire iki sözcüğün arasında, taban çizgisinin altında kalır ve hiç okunmaz; yanındaki harfe değebilir: V_su.
        if cap != 0.0 { for i in (1..out.len()).rev() {
            let (a, b) = (&out[i - 1], &out[i]);
            if (b.box_.x0 - a.box_.x1) as f64 > cap * 1.4 || a.text.ends_with('_') || b.text.starts_with('_') { continue }
            let (x0, x1) = (round(a.box_.x1 as f64 - cap * 0.25), round(b.box_.x0 as f64 + cap * 1.3));
            let base = rule.foot(b.box_.x0 as f64);
            let mut bar: Option<Kutu> = None;
            let mut y = round(base);
            while (y as f64) < (p.h as f64).min(base + cap * 0.45) {
                let mut from = x0;
                for x in x0..=x1 + 1 {
                    if x <= x1 && y >= 0 && { let o = y as i64 * p.w as i64 + x as i64; o >= 0 && p.gray.get(o as usize).is_some_and(|&g| g < INK) } { continue }
                    let n = (x - from) as f64;
                    if from > x0 && x <= x1 && n > cap * 0.4 && n < cap * 1.2 && p.inked(Kutu { x0: from + 3, x1: x - 4, y0: round(base - cap * 0.9), y1: round(base - cap * 0.08) }).is_none() { let q = Kutu { x0: from, x1: x - 1, y0: y, y1: y }; bar = Some(bar.map_or(q, |b| join(&[b, q]))) }
                    from = x + 1;
                }
                y += 1;
            }
            // Sonraki parçayı boydan boya geçen çizgi alt tire değil, onun kendi çizgisidir.
            if let Some(bar) = bar.filter(|r| high(r) < cap * 0.2 && r.x1 < b.box_.x1) {
                let b = &mut out[i];
                b.glue = true; b.box_.x0 = b.box_.x0.max(bar.x1 + 1);
                out.insert(i, Sozcuk { text: "_".into(), conf: 95.0, box_: grow(bar), glue: true, ..Default::default() });
            }
        } }
        let sums = out.iter().any(|w| digit(&w.text) || w.up);
        for w in &mut out {
            // Tek başına dik çizgi, sayı geçen satırda birdir.
            if sums && ["|", "I", "l", "!", "]"].contains(&w.text.as_str()) { w.text = "1".into(); w.conf = w.conf.max(SURE) }
            if self.langs.contains("tur") { for f in ["1s1", "1sı", "1si", "ıs1", "is1"] { if let Some(r) = w.text.strip_prefix(f) { if ["", ".", ",", ";", ":"].contains(&r) { w.text = format!("ısı{r}"); break } } } }
            // İngiliz birimlerinin küçük L harfi büyük I sanılır.
            if w.text.contains("Ib") { w.text = pound(&w.text) }
        }
        Ok(Dizi { baseline: l.baseline, words: out })
    }

    fn again(&mut self, now: Sozcuk, list: &[Kutu], cap: f64, left: i32, right: i32, s: &Sayfa, rule: &Olcu) -> R<Vec<Sozcuk>> {
        let p = &s.p;
        // Eşittir ve tire biçiminden tanınır; Türkçe harf takımında eşittir yoktur.
        if p.stripes(list, cap) == 2 { return Ok(vec![Sozcuk { text: "=".into(), conf: 96.0, box_: grow(join(list)), ..now }]) }
        let word = letters(&now.text);
        if now.conf >= if word && has(&now.text, "ıiIİ1") { 93.0 } else { SURE } && !now.text.is_empty() && !(bars_only(&now.text) && list.len() > 1) { return Ok(vec![now]) }
        // Türkçe ı, i ve I, iki dil birlikte okunurken karışır; böyle sözcükte yalnızca Türkçeye sorulur.
        if self.langs == "tur+eng" && word && has(&now.text, "ıiIİ1l|!") && now.text != "in" && !(len(&now.text) < 10 && now.text.split_once('/').is_some_and(|(_, r)| r.chars().any(char::is_lowercase))) {
            if self.second.is_none() { self.second = Some(Motor::open("tur")?); self.second_ready = false }
            if !self.second_ready { self.second.as_ref().unwrap().load(&p.gray, p.w, p.h)?; self.second_ready = true }
            let own: Vec<Bulunan> = self.look(true, join(list), ONE, left, right)?.into_iter().flat_map(|l| l.words).collect();
            let (text, conf) = if own.len() == 1 { (own[0].text.trim().to_string(), own[0].conf) } else { (String::new(), 0.0) };
            // İki okuma yalnızca ı ve i ayrımında farklıysa Türkçesi doğrudur.
            if len(&text) > 3 && alike(&text) == alike(&now.text) { return Ok(vec![Sozcuk { text, conf: now.conf.max(conf).max(SURE), ..now }]) }
            if conf > 60.0 && conf > now.conf - 15.0 && letter(&text) { return Ok(vec![Sozcuk { text, conf: now.conf.max(conf), ..now }]) }
        }
        let mut groups: Vec<Vec<Kutu>> = vec![];
        for g in if word && len(&now.text) > 2 { vec![list.to_vec()] } else { split(list, cap * 0.24) } {
            // Boşluksuz yazılmış eşittir de ayrı parçadır.
            match (0..g.len().saturating_sub(1)).find(|&i| p.stripes(&g[i..i + 2], cap) == 2) {
                None => groups.push(g),
                Some(at) => groups.extend([&g[..at], &g[at..at + 2], &g[at + 2..]].into_iter().filter(|x| !x.is_empty()).map(|x| x.to_vec()))
            }
        }
        let mut parts = vec![];
        for (i, g) in groups.iter().enumerate() {
            let b = join(g);
            let n = p.stripes(g, cap);
            let make = |text: String, conf: f64, box_: Kutu| Sozcuk { text, conf, box_, ..Default::default() };
            let w = if n == 2 { make("=".into(), 96.0, grow(b)) } else if n == 1 && !has(&now.text, "~≈") { make(if wide(&b) < cap * 0.5 { "-" } else { "–" }.into(), 90.0, grow(b)) } else {
                let words: Vec<Bulunan> = self.look_mended(b, ONE, if i > 0 { 5 } else { left }, if i + 1 < groups.len() { 5 } else { right }, s, Some(rule))?.into_iter().flat_map(|l| l.words).collect();
                make(words.iter().map(|x| x.text.as_str()).collect::<String>().trim().into(), words.iter().map(|x| x.conf).reduce(f64::min).unwrap_or(0.0), b)
            };
            if !w.text.is_empty() { parts.push(w) }
        }
        // Yüzde işareti parçalara ayrılınca sıfır okunur.
        let kept = |l: &[Sozcuk]| !now.text.contains('%') || l.iter().any(|x| x.text.contains('%'));
        if !parts.is_empty() && kept(&parts) && score(&parts) > now.conf { return Ok(parts) }
        // Okunamayan dik çizgi biçimli tek harf; satırda sayı varsa bir sayılır.
        if list.len() == 1 && now.conf < 45.0 && wide(&list[0]) < high(&list[0]) * 0.5 && high(&list[0]) > cap * 0.75 { return Ok(vec![Sozcuk { text: "|".into(), conf: 45.0, box_: list[0], ..now }]) }
        if groups.len() > 1 {
            let row: Vec<Sozcuk> = self.look_mended(join(list), ROW, left, right, s, Some(rule))?.into_iter().flat_map(|l| l.words).map(|x| Sozcuk { text: x.text.trim().into(), conf: x.conf, box_: x.bbox, ..Default::default() }).filter(|x| !x.text.is_empty()).collect();
            if !row.is_empty() && kept(&row) && score(&row) > now.conf { return Ok(row) }
        }
        Ok(vec![now])
    }

    /// Hiçbir sözcüğün altında kalmayan mürekkep: sayfa düzeni yüzünden atlanmış yazılar.
    fn missed(&self, known: &[Kutu], s: &Sayfa, rule: Option<&Olcu>) -> R<Vec<Dizi>> {
        let mut sizes: Vec<f64> = s.marks.iter().map(high).collect();
        sizes.sort_by(f64::total_cmp);
        let usual = sizes.get(sizes.len() >> 1).copied().unwrap_or(0.0);
        let mut free: Vec<Kutu> = s.marks.iter().filter(|b| high(b) > usual * 0.5 && high(b) < usual * 6.0 && !known.iter().any(|k| holds(k, b, 3.0))).copied().collect();
        free.sort_by_key(|b| b.x0);
        let mut rows: Vec<Vec<Kutu>> = vec![];
        for b in free {
            match rows.iter_mut().find(|r| { let e = r.last().unwrap(); ((b.x0 - e.x1) as f64) < 1.5 * high(e).max(high(&b)) && (b.y1.min(e.y1) - b.y0.max(e.y0)) as f64 > 0.4 * high(&b).min(high(e)) }) { Some(r) => r.push(b), None => rows.push(vec![b]) }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.len()));
        let mut out = vec![];
        for r in rows.iter().take(60) { for l in self.look_mended(join(r), ROW, 6, 6, s, rule)? {
            // Çizim ve leke de buraya düşer; yalnızca açıkça okunan alınır.
            out.push(Dizi { baseline: l.baseline, words: l.words.into_iter().filter(|w| w.text.chars().any(char::is_alphanumeric) && w.conf > if len(w.text.trim()) > 1 { 70.0 } else { 85.0 }).map(|w| Sozcuk { text: w.text.trim().into(), conf: w.conf, box_: w.bbox, ..Default::default() }).collect() })
        } }
        Ok(out)
    }

    /// Üst ve alt simgeler küçük olduğu için cümle içinde yanlış okunur. Aynı görünenler büyütülüp yan yana dizilir, yalnızca rakam olarak okunur; çoğunluk ne okunduysa hepsi odur.
    fn digits(&self, p: &Kagit, lines: &mut [Dizi]) -> R<()> {
        const H: usize = 34;
        struct Goz { at: (usize, usize), low: bool, n: usize, pic: Vec<u8>, seen: [u8; 140] }
        let mut kinds: Vec<Vec<Goz>> = vec![];
        for (a, l) in lines.iter().enumerate() { for (c, w) in l.words.iter().enumerate() {
            let b = w.box_;
            if !(w.up || w.low) || b.x1 <= b.x0 || b.y1 <= b.y0 { continue }
            let k = H as f64 / high(&b);
            let n = (wide(&b) * k).ceil() as usize;
            let mut pic = vec![0u8; n * H];
            for y in 0..H { for x in 0..n {
                let (sx, sy) = ((p.w as f64 - 2.0).min(b.x0 as f64 + x as f64 / k), (p.h as f64 - 2.0).min(b.y0 as f64 + y as f64 / k));
                let (ix, iy) = (sx.floor(), sy.floor());
                let (fx, fy, o) = (sx - ix, sy - iy, iy as usize * p.w + ix as usize);
                let g = |o: usize| p.gray[o] as f64;
                pic[y * n + x] = ((g(o) * (1.0 - fx) + g(o + 1) * fx) * (1.0 - fy) + (g(o + p.w) * (1.0 - fx) + g(o + p.w + 1) * fx) * fy) as u8;
            } }
            let mut seen = [0u8; 140];
            for y in 0..14 { for x in 0..10 { let (mut v, mut c) = (0u32, 0u32); for j in y * H / 14..((y + 1) * H).div_ceil(14) { for i in x * n / 10..((x + 1) * n).div_ceil(10) { v += pic[j * n + i] as u32; c += 1 } } seen[y * 10 + x] = v.checked_div(c).unwrap_or(0) as u8 } }
            let g = Goz { at: (a, c), low: w.low, n, pic, seen };
            match kinds.iter_mut().find(|k| (k[0].n as f64 - n as f64).abs() < H as f64 * 0.15 && k[0].seen.iter().zip(&g.seen).map(|(a, b)| a.abs_diff(*b) as f64).sum::<f64>() / 140.0 < 26.0) { Some(k) => k.push(g), None => kinds.push(vec![g]) }
        } }
        self.asked.set(None);
        self.main.mode(ROW);
        for kind in kinds.iter().take(80) {
            let row: Vec<&Goz> = (0..kind.len().clamp(3, 6)).map(|i| &kind[i % kind.len()]).collect();
            let (gap, edge) = (14, 40);
            let w = row.iter().map(|g| g.n + gap).sum::<usize>() + edge * 2;
            let mut sheet = vec![255u8; w * (H + 40)];
            let mut at = edge;
            let spots: Vec<(f64, f64)> = row.iter().map(|g| { for y in 0..H { sheet[(y + 20) * w + at..][..g.n].copy_from_slice(&g.pic[y * g.n..(y + 1) * g.n]) } at += g.n + gap; (at as f64 - g.n as f64 - gap as f64 * 1.5, at as f64 - gap as f64 / 2.0) }).collect();
            self.main.load(&sheet, w, H + 40)?;
            let take = |chars: &str| -> R<(String, f64)> {
                self.main.set("tessedit_char_whitelist", chars)?;
                let all: Vec<Harf> = self.main.read()?.into_iter().flat_map(|l| l.words).flat_map(|w| w.symbols).collect();
                let said: Vec<(String, f64)> = spots.iter().map(|s| { let own: Vec<&Harf> = all.iter().filter(|c| { let x = mx(&c.bbox); x >= s.0 && x < s.1 }).collect(); (own.iter().map(|c| c.text.as_str()).collect(), own.iter().map(|c| c.conf).reduce(f64::min).unwrap_or(0.0)) }).collect();
                let count = |t: &str| said.iter().filter(|x| x.0 == t).count();
                let mut best = &said[0].0;
                for (t, _) in &said { if count(t) > count(best) { best = t } }
                if count(best) * 2 > said.len() { Ok((best.clone(), middle(said.iter().filter(|x| x.0 == *best).map(|x| x.1).collect()))) } else { Ok((String::new(), 0.0)) }
            };
            let (text, conf) = take("0123456789-")?;
            // Alt simge sanılan küçük harf de olabilir (Os, V_su); serbest okununca da rakam çıkmalı.
            let real = conf >= 70.0 && digits_only(&text) && (!kind.iter().any(|g| g.low) || digit(&take("")?.0));
            for g in kind {
                let w = &mut lines[g.at.0].words[g.at.1];
                if w.low && !real {
                    w.low = false;
                    // İşaret olarak okunmuş simge rakam da çıkmadıysa uydurulmaz, görüntüde kalır.
                    w.text = if !w.was.is_empty() && w.was.chars().all(|c| c.is_alphabetic() || c.is_ascii_digit()) { w.was.clone() } else if conf > 45.0 && digits_only(&text) { text.clone() } else { String::new() };
                    w.conf = 60.0;
                } else { w.text = text.clone(); w.conf = conf }
            }
        }
        self.main.set("tessedit_char_whitelist", "")?;
        // Emin olunamayan üst simge yanlış yazılacağına görüntü olarak kalır.
        for l in lines { l.words.retain(|w| !w.text.is_empty() && !(w.up && w.conf < 70.0)) }
        Ok(())
    }
}
/// Harfe bitişik olmayan Ib, Ibf, Ibm: lb, lbf, lbm.
fn pound(t: &str) -> String {
    let c: Vec<char> = t.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == 'I' && c.get(i + 1) == Some(&'b') && (i == 0 || !c[i - 1].is_alphabetic()) {
            let e = i + 2 + c.get(i + 2).is_some_and(|c| "fm".contains(*c)) as usize;
            if !c.get(e).is_some_and(|c| c.is_alphabetic()) { out.push('l'); out.extend(&c[i + 1..e]); i = e; continue }
        }
        out.push(c[i]); i += 1;
    }
    out
}
/// Ters dönmüş simge kutusu bütün sayfayı okunmaz kılmaz.
#[allow(dead_code)]
pub fn ters_kutu() {
    let mut lines = vec![Dizi { baseline: Kutu::default(), words: vec![Sozcuk { text: "x".into(), low: true, box_: Kutu { x0: 8, y0: 1, x1: 3, y1: 5 }, ..Default::default() }] }];
    let p = crate::resim::paper(&crate::resim::Resim { data: vec![0; 400], w: 10, h: 10 });
    let r = Okur { langs: "".into(), own: None, main: Motor(std::ptr::null_mut(), Cell::default()), second: None, second_ready: true, asked: Cell::new(None), skip: HashSet::new() };
    let _ = r.digits(&p, &mut lines);
    std::mem::forget(r);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn area_stays_inside_the_picture() {
        let b = |x0, y0, x1, y1| Kutu { x0, y0, x1, y1 };
        assert_eq!(area(b(20, 20, 39, 29), 6, 6, (100, 50)), Some([14, 14, 32, 22]));
        assert_eq!(area(b(90, 40, 99, 49), 6, 6, (100, 50)), Some([84, 34, 16, 16]));
        assert_eq!(area(b(0, 0, 99, 49), 6, 6, (100, 50)), Some([0, 0, 100, 50]));
        assert_eq!(area(b(120, 10, 130, 20), 6, 6, (100, 50)), None);
    }
}

#[cfg(test)]
mod hizli {
    use super::*;
    fn word(t: &str, x: f64, y: f64, w: f64, h: f64) -> (String, [f64; 4]) { (t.into(), [x, y, w, h]) }
    #[test]
    fn detached_exponent_joins_its_unit() {
        let mut l = vec![vec![word("2", 126.0, 95.0, 8.0, 12.0)], vec![word("Alan", 10.0, 90.0, 60.0, 30.0), word("25", 76.0, 90.0, 24.0, 30.0), word("m", 104.0, 100.0, 20.0, 20.0)], vec![word("7", 300.0, 95.0, 8.0, 12.0)]];
        attach(&mut l);
        assert_eq!(l.iter().map(|l| l.iter().map(|w| w.0.as_str()).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>(), ["Alan 25 m²", "7"]);
    }
    #[test]
    fn small_raised_digit_is_an_exponent() {
        let (w, h) = (60, 40);
        let mut g = vec![255u8; w * h];
        let mut bar = |x: usize, y0: usize, y1: usize| for y in y0..y1 { for x in x..x + 4 { g[y * w + x] = 0 } };
        bar(5, 5, 35); bar(15, 5, 35); bar(25, 2, 18);
        let b = Kutu { x0: 3, y0: 0, x1: 32, y1: 38 };
        assert_eq!((raised(&g, w, &b, "104"), raised(&g, w, &b, "1x4"), raised(&g, w, &b, "14")), (1, 1, 0));
        let flat: Vec<u8> = (0..w * h).map(|i| if (5..35).contains(&(i / w)) && i % w % 10 < 4 { 0 } else { 255 }).collect();
        assert_eq!(raised(&flat, w, &Kutu { x0: 0, y0: 0, x1: 29, y1: 38 }, "104"), 0);
    }
    /// Windows'un motoru büyük İ ve Ğ'yi atlayabilir; yeri, kutuların arasında kalan mürekkepten bulunur.
    #[test]
    fn skipped_capital_is_found_between_the_boxes() {
        let (w, h) = (300usize, 60usize);
        let mut g = vec![250u8; w * h];
        let mut bar = |x0: usize, x1: usize, y0: usize, y1: usize| for y in y0..y1 { for x in x0..x1 { g[y * w + x] = 20 } };
        bar(40, 55, 20, 40); bar(58, 61, 20, 40); bar(64, 110, 20, 40); // Ş İ RKET
        bar(122, 160, 20, 40); bar(163, 166, 20, 40); // VERG İ
        bar(200, 202, 5, 58); bar(215, 250, 20, 40); // tablo çizgisi ve sözcük
        let l = [word("Ş", 40.0, 20.0, 14.0, 20.0), word("RKET", 64.0, 20.0, 45.0, 20.0), word("VERG", 122.0, 20.0, 37.0, 20.0), word("NO", 215.0, 20.0, 34.0, 20.0)];
        assert_eq!(gaps(&g, w, &l).iter().map(|q| (q.0, q.1, q.2.x0, q.2.x1)).collect::<Vec<_>>(), [(0, 1, 40, 110), (2, 2, 122, 166)]);
        assert!(gaps(&g, w, &l[1..2]).iter().all(|q| q.2.x0 < 64));
    }
    /// Çizim: her satır bir sıra, '#' mürekkep; `k` kat büyütülür, çevresine boşluk bırakılır.
    fn picture(rows: &[&str], k: usize) -> (Vec<u8>, usize) {
        let w = (rows.iter().map(|r| r.len()).max().unwrap() + 4) * k;
        let mut g = vec![250u8; w * (rows.len() + 4) * k];
        for (y, r) in rows.iter().enumerate() { for (x, c) in r.bytes().enumerate() { if c == b'#' { for j in 0..k { for i in 0..k { g[((y + 2) * k + j) * w + (x + 2) * k + i] = 20 } } } } }
        (g, w)
    }
    fn whole(g: &[u8], w: usize) -> Kutu { Kutu { x0: 0, y0: 0, x1: w as i32 - 1, y1: (g.len() / w) as i32 - 1 } }
    #[test]
    fn percent_is_known_by_its_shape() {
        // “2%” ve bitişik “96”
        let (g, w) = picture(&["###..###...#..", "..#..#.#..#...", "..#..###.#....", "###......#....", "#........#.###", "#.......#..#.#", "###....#...###"], 3);
        let l = signs(&blobs(&g, w, whole(&g, w), &[], 128));
        assert_eq!(l.len(), 2);
        assert!(!is_percent(&g, w, &l[0].0, 128) && is_percent(&g, w, &l[1].0, 128));
        assert_eq!(with_percent(&g, w, whole(&g, w), "20/0", 128).as_deref(), Some("2%"));
        assert_eq!(with_percent(&g, w, whole(&g, w), "296", 128).as_deref(), Some("2%"));
        // Harf sayısı tutmuyorsa rakama dokunulmaz.
        for t in ["2960", "1296", "2", "2%", "96"] { assert_eq!(with_percent(&g, w, whole(&g, w), t, 128), None, "{t}") }
        let (g, w) = picture(&["####..###", "#..#.#...", "#..#.#...", "####.####", "...#.#..#", "...###..#", "###..####"], 3);
        assert!(!is_percent(&g, w, &Kutu { x0: 6, y0: 6, x1: 32, y1: 26 }, 128));
        assert_eq!(with_percent(&g, w, whole(&g, w), "96", 128), None);
    }
    #[test]
    fn quote_read_as_one_is_mended() {
        // 7's ve 71s
        let (g, w) = picture(&["###.#....", "..#.#....", "..#...###", ".#....#..", ".#.....##", ".#....###"], 4);
        assert_eq!(with_quote(&g, w, whole(&g, w), "71s", 128).as_deref(), Some("7's"));
        let (g, w) = picture(&["###.#....", "..#.#....", "..#.#.###", ".#..#.#..", ".#..#..##", ".#..#.###"], 4);
        assert_eq!(with_quote(&g, w, whole(&g, w), "71s", 128), None);
        // Yanında başka harf olan sayı yarımdır; kesme işareti sayılmaz.
        let one = Kutu { x0: 8, y0: 8, x1: 19, y1: 31 };
        assert!(cut_short(&g, w, &one, true, 128) && !cut_short(&g, w, &one, false, 128));
    }
    #[test]
    fn letter_case_follows_the_height() {
        // L harfi tam boy; iki yanındaki s ya tam boy ya küçük.
        let big = ["###.#..###", "#...#..#..", "###.#..###", "..#.#....#", "..#.#....#", "###.##.###"];
        let small = ["....#.....", "....#.....", "###.#..###", "#...#..#..", "..#.#....#", "###.##.###"];
        for (rows, old, new) in [(&big, "sLs", "SLS"), (&small, "sLs", "sLs"), (&small, "Sls", "Sls")] {
            let (g, w) = picture(rows, 4);
            // Kısa sözcük tek başına değişmez; harfleri dörtten az olan simge olabilir.
            let mut l = vec![word(old, 4.0, 4.0, w as f64 - 9.0, 30.0)];
            by_size(&g, w, &mut l, 128);
            assert_eq!(l[0].0, old);
            let twice = |t: &str| format!("{t}{t}");
            let rows: Vec<String> = rows.iter().map(|r| format!("{r}..{r}")).collect();
            let (g, w) = picture(&rows.iter().map(|r| &r[..]).collect::<Vec<_>>(), 4);
            let mut l = vec![word(&twice(old), 4.0, 4.0, w as f64 - 9.0, 30.0)];
            by_size(&g, w, &mut l, 128);
            assert_eq!(l[0].0, twice(new), "{old}");
        }
    }
    #[test]
    fn capital_i_inside_a_word_is_an_l() {
        for (old, new) in [("YasaI", Some("Yasal")), ("değerIendirme", Some("değerlendirme")), ("MacIntosh", None), ("TypeII", None), ("SİCİL", None), ("Iğdır", None), ("aI", None)] { assert_eq!(inner_l(old).as_deref(), new, "{old}") }
    }
    #[test]
    fn only_missing_capitals_are_taken() {
        let f = |old: &str, new: &[&str]| fuller(old, new).map(|l| l.join(" "));
        assert_eq!(f("ŞRKET", &["ŞİRKET"]).as_deref(), Some("ŞİRKET"));
        assert_eq!(f("DERVŞOGLU", &["DERVİŞOĞLU"]).as_deref(), Some("DERVİŞOĞLU"));
        assert_eq!(f("VERGDARES", &["VERGİ", "DAİRESİ"]).as_deref(), Some("VERGİ DAİRESİ"));
        // Aynı, kısa, başka, rakamlı, küçük harfli ya da çizgiden gelen okuma alınmaz.
        for (old, new) in [("VERGİ", "VERGİ"), ("VERGİ", "VERG"), ("KİRA", "KATIP"), ("18", "418"), ("NO", "NO2"), ("data", "datatr"), ("İŞLEM", "İİŞLEM"), ("", "İ")] { assert_eq!(f(old, &[new]), None, "{old} {new}") }
    }
    /// Sağa doğru alçalan satır, PDF'te eksi açıdır; ters işaret sayfayı iki kat eğer.
    #[test]
    fn slope_is_measured_from_the_picture() {
        let (w, h) = (1240usize, 1754usize);
        // Sözcük boyunda koyu parçalar; kâğıt bir yana doğru kararır.
        let page = |deg: f64, lines: usize| -> Vec<u8> {
            let t = deg.to_radians().tan();
            (0..w * h).map(|i| {
                let (x, y) = ((i % w) as f64, (i / w) as f64);
                let paper = 250.0 - 80.0 * x / w as f64;
                let v = y - t * (x - 620.0) - 200.0;
                let ink = (120.0..1120.0).contains(&x) && v >= 0.0 && (v / 34.0) < lines as f64 && v % 34.0 < 14.0 && (x + (v / 34.0).floor() * 37.0) % 90.0 < 70.0;
                (if ink { paper * 0.2 } else { paper }) as u8
            }).collect()
        };
        // Motorun verdiği gibi düz sözcük kutuları, 90 noktada bir.
        let words = |lines: usize| -> Vec<_> { (0..lines).map(|n| (0..11).map(|k| word("ne", 120.0 + k as f64 * 90.0, 200.0 + n as f64 * 34.0, 70.0, 14.0)).collect::<Vec<_>>()).collect() };
        for (deg, near) in [(-12.0, -11.8), (-5.0, -5.0), (-2.0, -1.8), (-1.0, 0.0), (-0.5, 0.0), (0.0, 0.0), (0.3, 0.0), (0.5, 0.0), (1.0, 0.0), (1.5, 0.0), (2.0, 1.8), (10.0, 10.2)] {
            let (got, sure) = lean(&page(deg, 35), w, h, &words(35), near);
            assert!(sure && (got - deg).abs() < 0.12, "{deg} yerine {got}");
        }
        // Az satırlı düz sayfadaki eğik çizgili resim sayfayı eğdirmez.
        let mut g = page(0.0, 8);
        for y in 600..1600 { for x in 150..1100 { if (y as f64 - 0.14 * x as f64).rem_euclid(24.0) < 10.0 { g[y * w + x] = 20 } } }
        assert_eq!(lean(&g, w, h, &words(8), 0.0), (0.0, true));
        // Az satırda ve boş sayfada eğim aranmaz.
        assert_eq!((lean(&page(1.0, 4), w, h, &words(4), 0.0), lean(&page(1.0, 0), w, h, &words(8), 0.0)), ((0.0, false), (0.0, false)));
        // Üstü düz, altı eğik yazı: sayfa döndürülmez.
        let (flat, note) = (page(0.0, 40), page(-7.0, 40));
        let mixed: Vec<u8> = (0..w * h).map(|i| if i / w < 500 { flat[i] } else { note[i] }).collect();
        assert!(!lean(&mixed, w, h, &words(40), -7.0).1);
    }
    #[test]
    fn spin_turns_the_right_side_down() {
        let (x, y) = spin((200.0, 50.0), 200, 100, 90.0);
        assert!((x - 100.0).abs() < 1e-9 && (y - 150.0).abs() < 1e-9);
        let (x, y) = spin(spin((30.0, 80.0), 200, 100, 7.0), 200, 100, -7.0);
        assert!((x - 30.0).abs() < 1e-9 && (y - 80.0).abs() < 1e-9);
    }
    /// 1000 nokta boyunca 60 nokta alçalan satırda da yazı, düz satırdaki boydadır.
    #[test]
    fn slanted_line_keeps_its_size() {
        let line = |fall: i32| Dizi { baseline: Kutu { x0: 0, y0: 130, x1: 1050, y1: 130 + fall * 1050 / 1000 }, words: (0..11).map(|i| { let x = i * 100; let y = 100 + fall * (x + 25) / 1000; Sozcuk { text: "ne".into(), conf: 90.0, box_: Kutu { x0: x, y0: y, x1: x + 50, y1: y + 30 }, ..Default::default() } }).collect() };
        let size = |fall| crate::yazi::layer(&[line(fall)], 72.0)[0].size;
        assert!((size(60) - size(0)).abs() < 2.0, "{} yerine {}", size(0), size(60));
        assert_eq!(crate::yazi::layer(&[Dizi { words: vec![], ..line(0) }], 72.0).len(), 0);
    }
}
