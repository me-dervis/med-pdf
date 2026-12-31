//! Taranmış sayfayı düzenlenebilir yapar: sözcüklerin yazı tipi, boyutu, kalınlığı ve rengi görüntüden kestirilir.
use crate::formul::{Parca, Tire, formulas};
use crate::okur::{Dizi, Hata, Okur, Sayfa};
use crate::resim::{Cizgi, Kutu, Resim, Yer, light, peak, round};
use std::collections::HashMap;

pub type Renk = [u8; 3];
/// Harfin eni, mürekkep alanı, solundaki ve sağındaki boşluk, tabandan boyu (em).
#[derive(Clone, Copy, Default)]
pub struct Harf { pub w: f64, pub a: f64, pub l: f64, pub r: f64, pub t: f64 }
/// Bir yazı tipinin harfleri; `none`: tipte bulunmayan harf.
#[derive(Default)]
pub struct Tip { pub known: HashMap<char, Harf>, pub none: Harf }
impl Tip {
    fn of(&self, c: char) -> Harf { *self.known.get(&c).unwrap_or(&self.none) }
    fn width(&self, t: &str) -> f64 { t.chars().map(|c| self.of(c).w).sum() }
    fn area(&self, t: &str) -> f64 { t.chars().map(|c| self.of(c).a).sum() }
    fn top(&self, t: &str) -> f64 { t.chars().map(|c| self.of(c).t).fold(f64::NEG_INFINITY, f64::max) }
    fn left(&self, t: &str) -> f64 { t.chars().next().map_or(0.0, |c| self.of(c).l) }
    /// Mürekkebin kapladığı en.
    fn ink(&self, t: &str) -> f64 { (self.width(t) - self.left(t) - t.chars().next_back().map_or(0.0, |c| self.of(c).r)).max(0.05) }
}
/// Aile adı, düz ve kalın harfleri.
pub struct Aile { pub name: String, pub plain: Tip, pub bold: Tip }

#[derive(Clone, Debug, Default)]
pub struct Simge { pub text: String, pub ink: Yer }
/// `cover`: görüntüden silinecek yer. `ups`: sözcüğe bitişik üst ve alt simgeler.
#[derive(Clone, Debug, Default)]
pub struct Ham { pub text: String, pub conf: f64, pub ink: Yer, pub cover: Yer, pub ups: Vec<Simge>, pub base: f64, pub line: u32, pub area: f64, pub slant: f64, pub color: Renk }
/// Okunmuş ama yazı tipi henüz seçilmemiş sayfa. `votes`: yazı tiplerinin bu sayfaya uyumsuzluğu.
#[derive(Default)]
pub struct HamSayfa { pub formulas: u32, pub dpi: f64, pub angle: f64, pub raw: Vec<Ham>, pub rules: Vec<Cizgi>, pub confidence: f64, pub skipped: u32, pub votes: Vec<f64> }
pub struct Yazi<'a> { pub text: &'a str, pub x: f64, pub base: f64, pub ink: Yer, pub size: f64, pub stretch: f64, pub bold: bool, pub italic: bool, pub color: Renk }

fn median(mut v: Vec<f64>) -> f64 { v.sort_by(f64::total_cmp); v.get(v.len() >> 1).copied().unwrap_or(0.0) }
fn spread(c: &Renk) -> f64 { (c.iter().max().unwrap() - c.iter().min().unwrap()) as f64 }
fn word(t: &str) -> bool { t.chars().any(char::is_alphanumeric) }
fn hangs(t: &str) -> bool { t.chars().any(|c| "gjpqyçşÇŞğ,;()/@Q|[]{}_$".contains(c)) }
fn len(t: &str) -> usize { t.chars().count() }
fn sum(l: &[usize], f: impl Fn(usize) -> f64) -> f64 { l.iter().map(|&i| f(i)).sum() }

struct Bakis { area: f64, slant: f64, color: Renk, b: Kutu }
/// Sözcüğün gerçek sınırları, rengi, mürekkep alanı ve eğikliği.
fn look(p: &Resim, b: Kutu) -> Option<Bakis> {
    let (x0, y0, x1, y1) = (b.x0.max(0), b.y0.max(0), b.x1.min(p.w as i32 - 1), b.y1.min(p.h as i32 - 1));
    let at = |x: i32, y: i32| light(&p.data, (y as usize * p.w + x as usize) * 4);
    let (mut lo, mut hi) = (255f64, 0f64);
    let mut all = Vec::with_capacity(((x1 - x0 + 1).max(0) * (y1 - y0 + 1).max(0)) as usize);
    for y in y0..=y1 { for x in x0..=x1 { let l = at(x, y); lo = lo.min(l); hi = hi.max(l); all.push(l) } }
    if hi - lo < 40.0 { return None }
    // Zemin sözcüğün çevresinden okunur; kalın ve sıkışık harflerde içeride mürekkep zeminden çok olabilir.
    let mut bins = [0u32; 33];
    let mut ring = |x: i32, y: i32| if x >= 0 && y >= 0 && x < p.w as i32 && y < p.h as i32 { bins[at(x, y) as usize >> 3] += 1 };
    for x in x0 - 3..=x1 + 3 { for y in [y0 - 3, y0 - 2, y1 + 2, y1 + 3] { ring(x, y) } }
    for y in y0..=y1 { for x in [x0 - 3, x0 - 2, x1 + 2, x1 + 3] { ring(x, y) } }
    let mut ground = (peak(&bins) * 8 + 4) as f64;
    // Dar şeritte çevre şeridin dışına, dar okunmuş kutuda ise harflerin üstüne düşer. Çevre kararsızsa sözcüğe en yakın düz satır zemindir.
    let near: u32 = bins.iter().enumerate().filter(|(i, _)| ((i * 8 + 4) as f64 - ground).abs() <= 16.0).map(|x| x.1).sum();
    if (near as f64) < 0.7 * bins.iter().sum::<u32>() as f64 {
        let plain = |y: i32| -> Option<f64> {
            if y < 0 || y >= p.h as i32 { return None }
            let row: Vec<f64> = (x0..=x1).map(|x| at(x, y)).collect();
            let mid = median(row.clone());
            ((mid - lo).abs().min((mid - hi).abs()) < 24.0 && row.iter().filter(|l| (*l - mid).abs() < 16.0).count() as f64 > row.len() as f64 * 0.9).then_some(mid)
        };
        let mid = (y0 + y1) >> 1;
        if let Some(l) = (0..=y1 - y0).find_map(|i| plain(mid - i).or_else(|| plain(mid + i))) { ground = l }
    }
    let dark = ground > (lo + hi) / 2.0;
    let cut = (if dark { lo } else { hi } + ground) / 2.0;
    let mut px: Vec<(f64, i32, i32)> = vec![];
    let mut o = Kutu { x0: x1, y0: y1, x1: x0, y1: y0 };
    let n = (x1 - x0 + 1) as usize;
    for (i, &l) in all.iter().enumerate() { if if dark { l < cut } else { l > cut } { let (x, y) = (x0 + (i % n) as i32, y0 + (i / n) as i32); px.push((l, x, y)); o = Kutu { x0: o.x0.min(x), y0: o.y0.min(y), x1: o.x1.max(x), y1: o.y1.max(y) } } }
    if px.len() < 4 { return None }
    px.sort_by(|a, b| if dark { a.0.total_cmp(&b.0) } else { b.0.total_cmp(&a.0) });
    let core = &px[..px.len() >> 1];
    let full = core[core.len() >> 2].0;
    let d = if ground - full == 0.0 { 1.0 } else { ground - full };
    let area = all.iter().map(|l| ((ground - l) / d - 0.08).clamp(0.0, 1.0)).sum();
    // Dik çizgiler, doğru eğiklikte üst üste toplanınca en keskin izi verir.
    let mut bin = vec![];
    let mut sharp = |s: f64| -> f64 { bin.clear(); bin.resize(n + (y1 - y0 + 1) as usize + 2, 0u32); for q in &px { bin[(round(q.1 as f64 + (q.2 - o.y0) as f64 * s) - x0) as usize] += 1 } bin.iter().map(|&v| v as f64 * v as f64).sum() };
    let slant = sharp(0.2) / sharp(0.0);
    let color = std::array::from_fn(|c| { let mut v: Vec<u8> = core.iter().map(|q| p.data[(q.2 as usize * p.w + q.1 as usize) * 4 + c]).collect(); v.sort_unstable(); v[v.len() >> 1] });
    Some(Bakis { area, slant, color, b: o })
}

/// Birinci adım: sayfadaki sözcükler okunur, her birinin yeri ve rengi görüntüden alınır.
pub fn lift_read(reader: &mut Okur, dpi: f64, fonts: &[Aile], show: &mut dyn FnMut(f64) -> Result<Sayfa, Hata>) -> Result<HamSayfa, Hata> {
    let (angle, page, lines) = reader.read(true, show)?;
    let k = 72.0 / dpi;
    let at = |b: &Kutu| Yer { x: b.x0 as f64 * k, y: b.y0 as f64 * k, w: (b.x1 - b.x0 + 1) as f64 * k, h: (b.y1 - b.y0 + 1) as f64 * k };
    let mut raw: Vec<Ham> = vec![];
    let mut skipped = 0;
    for (n, l) in lines.iter().enumerate() {
        let line = n as u32 + 1;
        let b = l.baseline;
        let slope = if b.x1 > b.x0 { (b.y1 - b.y0) as f64 / (b.x1 - b.x0) as f64 } else { 0.0 };
        let plain: Vec<_> = l.words.iter().filter(|w| !w.up && !w.low).collect();
        let mean = plain.iter().map(|w| w.conf).sum::<f64>() / plain.len().max(1) as f64;
        let from = raw.len();
        let mut host = false;
        for (i, w) in l.words.iter().enumerate() {
            if w.up || w.low {
                // Taşıyan sözcük görüntüde kaldıysa üst simgesi de kalır.
                if host { raw.last_mut().unwrap().ups.push(Simge { text: w.text.clone(), ink: at(&w.box_) }) } else { skipped += 1 }
                continue
            }
            host = false;
            let (mut text, mut conf) = (w.text.clone(), w.conf);
            if text.is_empty() { continue }
            let seen = look(&page.pic, w.box_);
            // Telefon numarasının başındaki artı, küçük yazıda yıldız sanılır.
            if text.strip_prefix('*').is_some_and(|t| (10..=13).contains(&t.len()) && t.bytes().all(|c| c.is_ascii_digit())) { text.replace_range(..1, "+") }
            // Yuvarlak madde işareti çoğunlukla “e” ya da “o” diye okunur; içi dolu olduğundan ayırt edilir.
            if let Some(s) = &seen && i == 0 && l.words.len() > 1 && len(&text) == 1 && "eo©®«»¢*·°.".contains(&text) {
                let (bw, bh) = ((s.b.x1 - s.b.x0 + 1) as f64, (s.b.y1 - s.b.y0 + 1) as f64);
                if (bw - bh).abs() < 0.25 * bh && s.area > 0.62 * bw * bh && bh > 5.0 && (b.y0 - s.b.y1) as f64 > bh * 0.15 { text = "•".into(); conf = 95.0 }
            }
            // Okunduğu kesin olmayan parça, çizgi ya da leke görüntü olarak kalır.
            let Some(s) = seen.filter(|_| !(conf < 45.0 || mean < 50.0 || (!word(&text) && (conf < 80.0 || !text.chars().all(|c| "-–—•·.,:;/&()%+=*\"'“”‘’°<>_".contains(c)))))) else { skipped += 1; continue };
            let base = w.foot.unwrap_or_else(|| b.y0 as f64 + slope * ((w.box_.x0 + w.box_.x1) as f64 / 2.0 - b.x0 as f64));
            let cover = at(&Kutu { x0: s.b.x0.min(w.box_.x0), y0: s.b.y0.min(w.box_.y0), x1: s.b.x1.max(w.box_.x1), y1: s.b.y1.max(w.box_.y1) });
            raw.push(Ham { text, conf, line, cover, base: base * k, area: s.area * k * k, slant: s.slant, color: s.color, ink: at(&s.b), ups: vec![] });
            host = true;
        }
        // Aynı yer iki kez okunduysa daha emin olunan kalır.
        for i in (from..raw.len()).rev() {
            let a = raw[i].ink;
            let over = |a0: f64, a1: f64, b0: f64, b1: f64| (a0 + a1).min(b0 + b1) - a0.max(b0) > 0.4 * a1.min(b1);
            if let Some(t) = raw[..i].iter().position(|r| over(a.x, a.w, r.ink.x, r.ink.w) && over(a.y, a.h, r.ink.y, r.ink.h)) {
                let it = raw.remove(i);
                if raw[t].conf < it.conf { let line = raw[t].line; raw[t] = Ham { line, ..it } }
            }
        }
        // Çoğu okunamayan satır el yazısı ya da imzadır; içinden tek sözcük çekilip alınmaz.
        let own = &raw[from..];
        let size: usize = own.iter().map(|w| len(w.text.trim())).sum();
        let whole: usize = plain.iter().map(|w| len(w.text.trim())).sum();
        // Renkli kalemle yazılmış, tam okunamayan satır da el yazısıdır.
        let inked = !own.is_empty() && median(own.iter().map(|w| spread(&w.color)).collect()) > 45.0 && (own.len() < plain.len() || own.iter().any(|w| w.conf < 80.0)) && mean < 88.0;
        if !own.is_empty() && (inked || (size as f64) < whole as f64 * 0.5) { skipped += own.len() as u32; raw.truncate(from) }
    }
    let streaks = |down: bool| -> Vec<Tire> { page.bars.iter().filter(|b| b.down == down).map(|b| Tire { at: b.at * k, a: b.a * k, b: b.b * k }).collect() };
    let tokens: Vec<Parca> = raw.iter().map(|w| Parca { text: &w.text, ink: w.ink, slant: w.slant, line: w.line as usize, sure: w.conf > 84.0 }).collect();
    let zones = formulas(&tokens, &page.marks.iter().map(at).collect::<Vec<_>>(), &streaks(false), &streaks(true));
    let inside = |x: f64, y: f64| zones.iter().any(|z| x > z.x - 1.0 && x < z.x + z.w + 1.0 && y > z.y - 1.0 && y < z.y + z.h + 1.0);
    raw.retain(|w| !inside(w.ink.x + w.ink.w / 2.0, w.ink.y + w.ink.h / 2.0));
    // Grafik ızgarası gibi yüzlerce çizgide yalnızca uzunlar alınır.
    let mut rules: Vec<Cizgi> = page.bars.iter().filter(|b| b.down || !inside((b.a + b.b) / 2.0 * k, b.at * k)).copied().collect();
    rules.sort_by(|a, b| (b.b - b.a).total_cmp(&(a.b - a.a)));
    rules.truncate(300);
    for r in &mut rules { r.at *= k; r.a *= k; r.b *= k; r.thick = (r.thick * k).max(0.3) }
    let votes = fonts.iter().map(|f| misfit(&raw, f)).collect();
    Ok(HamSayfa { formulas: zones.len() as u32, dpi: dpi.min(200.0), angle, confidence: if raw.is_empty() { 0.0 } else { raw.iter().map(|r| r.conf).sum::<f64>() / raw.len() as f64 }, raw, rules, skipped, votes })
}

/// `across`: enine göre boy; tek tek noktalarla ölçülen yükseklikten daha incedir.
#[derive(Clone)]
struct Oge { list: Vec<usize>, own: f64, size: f64, across: f64 }
/// Yan yana duran ama ayrı boydaki, ayrı satırdaki ya da aralarında geniş boşluk olan parçalar ayrı ele alınır.
fn parts(raw: &[Ham], some: &[usize], m: &Tip) -> Vec<Oge> {
    let mut lines: Vec<(u32, Vec<usize>)> = vec![];
    for &i in some { match lines.iter_mut().rfind(|l| l.0 == raw[i].line) { Some(l) => l.1.push(i), None => lines.push((raw[i].line, vec![i])) } }
    let mut out = vec![];
    for (_, l) in lines {
        let mut all: Vec<Vec<usize>> = vec![vec![]];
        for i in l {
            let now = all.last_mut().unwrap();
            if let Some(&p) = now.last() {
                let (w, p) = (&raw[i], &raw[p]);
                let h = p.ink.h.max(median(now.iter().map(|&x| raw[x].ink.h).collect())).min(w.ink.h.max(4.0));
                if w.ink.x - p.ink.x - p.ink.w > h * 3.0 || (word(&w.text) && word(&p.text) && (w.ink.y + w.ink.h).min(p.ink.y + p.ink.h) - w.ink.y.max(p.ink.y) < h * 0.3) { all.push(vec![i]); continue }
            }
            now.push(i);
        }
        for list in all {
            // Taban çizgisi, altına sarkan harfi olmayan sözcüklerin altıdır.
            let flat: Vec<f64> = list.iter().map(|&i| &raw[i]).filter(|w| word(&w.text) && !hangs(&w.text)).map(|w| w.ink.y + w.ink.h).collect();
            let own = if flat.is_empty() { median(list.iter().map(|&i| raw[i].base).collect()) } else { median(flat) };
            let heights: Vec<f64> = list.iter().map(|&i| &raw[i]).filter(|w| word(&w.text) && own - w.ink.y > 0.0).map(|w| (own - w.ink.y) / m.top(&w.text)).collect();
            let across = sum(&list, |i| raw[i].ink.w) / sum(&list, |i| m.ink(&raw[i].text));
            // Harfin bulanık kenarı boyu bir parça büyük gösterir.
            let mut size = if heights.is_empty() { across } else { median(heights) * 0.97 };
            // Boy ile en birbirini tutmuyorsa (leke, çizgi) enine güvenilir.
            if size > across * 1.5 { size = across }
            out.push(Oge { list, own, size, across });
        }
    }
    out
}
/// Yazı tipi: sözcük genişliklerinin beklenene oranı ne kadar oynuyor. Doğru tipte bütün sözcükler aynı orandadır.
fn misfit(raw: &[Ham], f: &Aile) -> f64 {
    let long: Vec<(usize, f64)> = parts(raw, &Vec::from_iter(0..raw.len()), &f.plain).iter().flat_map(|p| p.list.iter().filter(|&&i| len(&raw[i].text) > 3).map(|&i| (i, p.size))).collect();
    if long.is_empty() { return 1.0 }
    [&f.plain, &f.bold].iter().map(|m| {
        let ratio: Vec<f64> = long.iter().map(|&(i, size)| (raw[i].ink.w / (m.ink(&raw[i].text) * size)).ln()).collect();
        let mid = median(ratio.clone());
        median(ratio.iter().map(|r| (r - mid).abs()).collect()) + mid.abs() * 0.1
    }).fold(f64::INFINITY, f64::min)
}
/// İki ya da daha çok basamaklı, içinde nokta ve virgül olabilen sayı.
fn number(t: &str) -> bool { let b = t.as_bytes(); b.len() > 2 && b[0].is_ascii_digit() && b[b.len() - 1].is_ascii_digit() && b.iter().all(|c| c.is_ascii_digit() || *c == b'.' || *c == b',') }
/// Yerine sığmayan ya da yerini doldurmayan metin yanlış okunmuştur (8.2 yerine 857); yanlış yazılacağına görüntüde kalır.
pub fn misread(raw: &[Ham], m: &Tip) -> Vec<usize> {
    struct Uyum { i: usize, tall: f64, size: f64, fit: f64, number: bool }
    let mut all: Vec<Uyum> = parts(raw, &Vec::from_iter(0..raw.len()), m).iter().flat_map(|p| p.list.iter().filter(|&&i| word(&raw[i].text)).map(|&i| { let w = &raw[i]; Uyum { i, tall: w.cover.h / (m.top(&w.text) * p.size), size: p.size, fit: (w.ink.w / (m.ink(&w.text) * p.size)).ln(), number: number(&w.text) } })).collect();
    let usual = median(all.iter().filter(|x| len(&raw[x.i].text) > 3).map(|x| x.fit).collect());
    // Rakamların eni birbirine eşittir; bir rakamlık fark bile belli olur.
    let size = median(all.iter().filter(|x| x.number).map(|x| x.size).collect());
    // Tek sayının boyu bir noktayla oynar; aynı boydakiler ortak boyla ölçülür.
    for x in all.iter_mut().filter(|x| x.number) { let d = (x.size / size).ln(); if d.abs() < 0.15 { x.fit += d } }
    let fits: Vec<f64> = all.iter().filter(|x| x.number).map(|x| x.fit).collect();
    let digits = (fits.len() > 7).then(|| median(fits));
    all.iter().filter(|x| x.tall < 0.6 || raw[x.i].cover.h < 2.0 || (x.fit - usual).abs() > 0.55 || (x.number && digits.is_some_and(|d| (x.fit - d).abs() > 0.11))).map(|x| x.i).collect()
}

/// Belge çoğunlukla tek yazı tipiyle yazılır. Sayfanın kendi sonucu belirgin üstün değilse belgeninki alınır.
pub fn family(votes: &[f64], common: usize) -> usize {
    let best = (0..votes.len()).min_by(|&a, &b| votes[a].total_cmp(&votes[b])).unwrap_or(common);
    if votes[best] < votes.get(common).copied().unwrap_or(f64::INFINITY) * 0.8 { best } else { common }
}
/// İkinci adım: yazı tipi, boyut ve kalınlık seçilir. İkinci değer görüntü olarak kalan sözcük sayısıdır.
pub fn fit_words<'a>(raw: &'a [Ham], f: &Aile) -> (Vec<Yazi<'a>>, u32) {
    let (plain, bold) = (&f.plain, &f.bold);
    let text = |i: usize| raw[i].text.as_str();
    // İki satır birbirine karışmışsa sözcük boyundan belli olur; görüntü olarak kalır.
    let mut mixed = vec![false; raw.len()];
    for p in parts(raw, &Vec::from_iter(0..raw.len()), plain) { for &i in &p.list { if raw[i].ink.h > p.size * 1.45 { mixed[i] = true } } }
    for i in misread(raw, plain) { mixed[i] = true }
    let every = parts(raw, &Vec::from_iter((0..raw.len()).filter(|&i| !mixed[i])), plain);
    let left = mixed.iter().filter(|&&x| x).count();
    if every.is_empty() { return (vec![], left as u32) }
    let body = median(every.iter().flat_map(|p| p.list.iter().map(|_| p.size)).collect());
    // Harfleri açılmış ya da kendine özgü biçimli iri yazı çoğunlukla logodur; görüntü olarak kalır.
    let logo = |p: &Oge| -> bool {
        if p.size <= body * 1.35 { return false }
        if p.list.len() == 1 && len(text(p.list[0])) < 6 && raw[p.list[0]].conf < 85.0 { return true }
        let letters: usize = p.list.iter().map(|&i| len(text(i))).sum();
        let ratio = sum(&p.list, |i| raw[i].ink.w) / (sum(&p.list, |i| plain.ink(text(i))) * p.size);
        let inked = median(p.list.iter().map(|&i| spread(&raw[i].color)).collect()) > 45.0;
        (inked && ratio.ln().abs() > 0.2) || !(0.6..=1.4).contains(&ratio) || letters < 3
    };
    let words = |l: &[Oge]| l.iter().map(|p| p.list.len()).sum::<usize>();
    let total = words(&every);
    let info: Vec<Oge> = every.into_iter().filter(|p| !logo(p)).collect();
    let left = left + total - words(&info);
    // Birbirine yakın boyutlar aynı boyuttur; satırdan satıra oynayan ölçü tek değere iner.
    let mut order = Vec::from_iter(0..info.len());
    order.sort_by(|&a, &b| info[a].size.total_cmp(&info[b].size));
    let mut groups: Vec<(Vec<f64>, Vec<usize>)> = vec![];
    for i in order {
        let l = &info[i];
        let sizes = l.list.iter().map(|_| l.size);
        match groups.last_mut() { Some(g) if l.size < median(g.0.clone()) * 1.12 => { g.0.extend(sizes); g.1.push(i) } _ => groups.push((sizes.collect(), vec![i])) }
    }
    let half = |x: f64| (x * 2.0 + 0.5).floor() / 2.0;
    // Yükseklik bir noktanın payıyla yuvarlanır (12 punto 11,6 çıkar); en de aynı boyu gösteriyorsa ondan okunur.
    let size_in = |g: &(Vec<f64>, Vec<usize>)| { let (tall, across) = (median(g.0.clone()), median(g.1.iter().flat_map(|&i| info[i].list.iter().map(move |_| i)).map(|i| info[i].across).collect())); half(if (across / tall).ln().abs() < 0.05 { across } else { tall }).max(3.0) };
    let mut size_of = vec![0.0; info.len()];
    for g in &groups { let s = size_in(g); for &i in &g.1 { size_of[i] = s } }
    // Leke yüzünden boyu yanlış ölçülen satır: eni, sayfadaki başka bir boyutla daha iyi tutuyorsa o boyuttadır.
    let common: Vec<f64> = groups.iter().filter(|g| g.0.len() > 4).map(size_in).collect();
    for (l, size) in info.iter().zip(&mut size_of) {
        let wide = [plain, bold].map(|m| sum(&l.list, |i| raw[i].ink.w) / sum(&l.list, |i| m.ink(text(i))));
        let off = |s: f64| wide.iter().map(|x| (x / s).ln().abs()).fold(f64::INFINITY, f64::min);
        // Kümenin kıyısında kalan satırın kendi ölçüsü enine daha iyi uyuyorsa o alınır.
        if (l.size / *size).ln().abs() > 0.06 && off(l.size) < off(*size) - 0.04 { *size = half(l.size).max(3.0) }
        let near = common.iter().copied().filter(|c| *c > l.size * 0.65 && *c < l.size * 1.5).min_by(|a, b| off(*a).total_cmp(&off(*b)));
        if let Some(n) = near && off(*size) > 0.16 && off(n) < 0.08 { *size = n }
    }
    // Taramanın koyuluğu (g) aynı renkteki yazılarda aynıdır; sözcüklerin düz ve kalın alanlarına en iyi oturan değer aranır.
    struct Olgu { i: usize, size: f64, thin: f64, gain: f64 }
    let facts: Vec<Olgu> = info.iter().zip(&size_of).flat_map(|(l, &size)| l.list.iter().filter(|&&i| word(text(i))).map(move |&i| Olgu { i, size, thin: (raw[i].area / (plain.area(text(i)) * size * size)).ln(), gain: (bold.area(text(i)) / plain.area(text(i))).ln().max(0.1) })).collect();
    let darkness = |list: &[&Olgu]| -> f64 {
        let (mut g, mut least, mut t) = (0.0, f64::INFINITY, -0.5);
        let all = 0.01 + list.iter().map(|f| len(text(f.i)) as f64).sum::<f64>();
        while t <= 0.6 {
            let miss = list.iter().map(|f| 0.25f64.min((f.thin - t).abs()).min((f.thin - t - f.gain).abs()) * len(text(f.i)) as f64).sum::<f64>() / all + (t - 0.05).abs() * 0.06;
            if miss < least { (g, least) = (t, miss) }
            t += 0.02;
        }
        g
    };
    // Soluk yazı, koyu zemindeki açık yazı ve küçük yazı başka koyulukta görünür; kendi içinde değerlendirilir.
    let shade = |f: &Olgu| -> usize { let c = &raw[f.i].color; let v = light(c, 0); (if v < 80.0 { 0 } else if v < 125.0 { 1 } else if v < 180.0 { 2 } else { 3 }) + if f.size < body * 0.92 { 4 } else { 0 } };
    let all = darkness(&facts.iter().collect::<Vec<_>>());
    let own: [f64; 8] = std::array::from_fn(|k| { let l: Vec<&Olgu> = facts.iter().filter(|f| shade(f) == k).collect(); if l.len() < 8 { all } else { darkness(&l) } });
    let mut lean: Vec<Option<f64>> = vec![None; raw.len()];
    for f in &facts { lean[f.i] = Some((f.thin - own[shade(f)]) / f.gain) }
    let mut out = vec![];
    for (l, &size) in info.iter().zip(&size_of) {
        // Kısa sözcüğün ölçümü oynaktır; yanındakilerle birlikte karar verilir.
        let v: Vec<(Option<f64>, f64)> = l.list.iter().map(|&i| (lean[i], len(text(i)).min(8) as f64)).collect();
        let mean = |a: usize, b: usize| -> f64 { let (mut s, mut n) = (0.0, 0.0); for q in &v[a..=b.min(v.len() - 1)] { if let Some(x) = q.0 { s += x * q.1; n += q.1 } } if n > 0.0 { s / n } else { 0.0 } };
        let whole = mean(0, v.len() - 1);
        let heavy: Vec<bool> = v.iter().enumerate().map(|(i, q)| { let own = q.0.unwrap_or(whole); let around = mean(i.saturating_sub(1), i + 1); whole > 0.72 || if q.1 < 4.0 { (own + around) / 2.0 > 0.6 } else { own * 0.85 + around * 0.15 > 0.55 } }).collect();
        let face = |i: usize| if heavy[i] { bold } else { plain };
        let fifty = |x: f64| (x * 50.0 + 0.5).floor() / 50.0;
        let stretch = fifty((sum(&l.list, |i| raw[i].ink.w) / l.list.iter().enumerate().map(|(n, &i)| face(n).ink(text(i)) * size).sum::<f64>()).clamp(0.62, 1.45));
        let long: Vec<usize> = l.list.iter().copied().filter(|&i| len(text(i)) > 3).collect();
        let italic = long.iter().map(|&i| len(text(i))).sum::<usize>() > 7 && median(long.iter().map(|&i| raw[i].slant).collect()) > 1.08;
        let tint: Renk = std::array::from_fn(|c| median(l.list.iter().map(|&i| raw[i].color[c] as f64).collect()) as u8);
        for (n, &i) in l.list.iter().enumerate() {
            let w = &raw[i];
            let c = if (0..3).any(|j| w.color[j].abs_diff(tint[j]) > 60) { w.color } else { tint };
            // Taramanın solgun siyahı siyah sayılır.
            let color = if spread(&c) < 34.0 && c.iter().all(|&v| v < 120) { [0; 3] } else { c };
            let m = face(n);
            let x = w.ink.x - m.left(&w.text) * size * stretch;
            // Ortak genişlikte çizilince sonraki sözcüğe yapışan sözcük kendi yerine sığdırılır; yoksa aradaki boşluk kaybolur.
            let long = m.width(&w.text) * size;
            let mut own = stretch;
            if let Some(&q) = l.list.get(n + 1) {
                let room = raw[q].ink.x - w.ink.x - w.ink.w;
                let limit = raw[q].ink.x - room.min(0.24 * size) - x;
                if room > 0.15 * size && long * stretch > limit { own = 0.62f64.max(stretch * 0.85).max((limit / long * 100.0).floor() / 100.0) }
            }
            out.push(Yazi { text: &w.text, x, base: l.own, ink: w.cover, size, stretch: own, bold: heavy[n], italic, color });
            for u in &w.ups {
                let small = size.min(half(u.ink.h / m.top(&u.text) * 0.97).max(2.0));
                let fit = fifty((u.ink.w / (m.ink(&u.text) * small)).clamp(0.65, 1.4));
                out.push(Yazi { text: &u.text, x: u.ink.x - m.left(&u.text) * small * fit, base: u.ink.y + u.ink.h, ink: u.ink, size: small, stretch: fit, bold: heavy[n], italic, color });
            }
        }
    }
    (out, left as u32)
}

/// Arama katmanının bir sözcüğü.
pub struct Katman { pub text: String, pub x: f64, pub y: f64, pub width: f64, pub size: f64, pub conf: f64 }
/// Bitişik parçalar aranırken bir bütün bulunsun diye tek sözcük olur: “m” ve “2”, “m²” diye yazılır.
pub fn layer(lines: &[Dizi], dpi: f64) -> Vec<Katman> {
    let k = 72.0 / dpi;
    let mut out = vec![];
    for l in lines {
        let mut whole: Vec<(String, f64, Kutu)> = vec![];
        for w in &l.words {
            let text: String = if w.up { w.text.chars().map(|c| match c { '0'..='9' => "⁰¹²³⁴⁵⁶⁷⁸⁹".chars().nth(c as usize - 48).unwrap(), '-' => '⁻', c => c }).collect() } else { w.text.clone() };
            match whole.last_mut() {
                Some(o) if w.glue => { o.0 += &text; o.1 = o.1.min(w.conf); o.2 = Kutu { x0: o.2.x0, y0: o.2.y0.min(w.box_.y0), x1: w.box_.x1, y1: o.2.y1.max(w.box_.y1) } }
                _ => whole.push((text, w.conf, w.box_))
            }
        }
        let b = l.baseline;
        let slope = if b.x1 > b.x0 { (b.y1 - b.y0) as f64 / (b.x1 - b.x0) as f64 } else { 0.0 };
        // Eğri satırın iki ucu arasındaki yükseklik farkı yazı boyuna katılmaz; yoksa harfler komşu satırlara taşar.
        let off = |q: &Kutu| slope * ((q.x0 + q.x1) as f64 / 2.0 - b.x0 as f64);
        let high = (l.words.iter().map(|w| w.box_.y1 as f64 - off(&w.box_)).fold(f64::MIN, f64::max) - l.words.iter().map(|w| w.box_.y0 as f64 - off(&w.box_)).fold(f64::MAX, f64::min)).max(0.0);
        for (text, conf, q) in whole {
            if conf < 20.0 { continue }
            let y = b.y0 as f64 + off(&q);
            out.push(Katman { text: text + " ", conf, x: q.x0 as f64 * k, y: y * k, width: (q.x1 - q.x0) as f64 * k * 1.02, size: (high * k / 1.05).max(3.0) });
        }
    }
    out
}
