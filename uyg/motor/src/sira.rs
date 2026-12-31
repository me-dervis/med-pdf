//! Türkçe sözlük sırası: önce noktalama, sonra rakam, sonra harf; aksan ve büyük harf yalnızca eşitliği bozar.
use std::cmp::Ordering;
use unicode_normalization::UnicodeNormalization;

const SIGNS: &str = "_-‐‑‒–—,;:!?.…'‘’\"“”()[]{}@*/\\&#%`´^+<=>|~$€";
const LETTERS: &str = "abcçdefgğhıijklmnoöpqrsştuüvwxyz";
/// Harfin sınıfı ve sırası, aksanı ve büyüklüğü.
fn key(c: char) -> (u32, u32, u32) {
    if crate::ara::blank(c) { return (0, 0, 0) }
    if let Some(i) = SIGNS.chars().position(|x| x == c) { return (1 + i as u32, 0, 0) }
    if let Some(d) = c.to_digit(10) { return (1000 + d, 0, 0) }
    let low = match c { 'I' => 'ı', 'İ' => 'i', c => c.to_lowercase().next().unwrap_or(c) };
    let big = (low != c) as u32;
    let at = |c: char| LETTERS.chars().position(|x| x == c).map(|i| 2000 + i as u32);
    if let Some(i) = at(low) { return (i, 0, big) }
    let mut parts = std::iter::once(low).nfd();
    let base = parts.next().unwrap_or(low);
    match at(base) { Some(i) => (i, parts.next().map_or(0, |m| m as u32), big), None => (if c.is_alphabetic() { 3000 } else { 500 } + low as u32, 0, big) }
}
/// `numeric`: rakam dizileri sayı olarak karşılaştırılır (sayfa2, sayfa10).
pub fn compare(a: &str, b: &str, numeric: bool) -> Ordering {
    let keys = |s: &str| -> Vec<(u32, u32, u32)> {
        let c: Vec<char> = s.nfc().collect();
        let (mut out, mut i) = (vec![], 0);
        while i < c.len() {
            if !numeric || !c[i].is_ascii_digit() { out.push(key(c[i])); i += 1; continue }
            let from = i;
            while i < c.len() && c[i].is_ascii_digit() { i += 1 }
            let zero = c[from..i].iter().take_while(|x| **x == '0').count();
            let own = &c[from + zero..i];
            // Uzun sayı büyüktür; boyu eşitse rakamlar sırayla bakılır.
            out.push((1000 + own.len() as u32, 0, 0));
            out.extend(own.iter().map(|d| (1000 + d.to_digit(10).unwrap(), 0, 0)));
        }
        out
    };
    let (x, y) = (keys(a), keys(b));
    let by = |f: fn(&(u32, u32, u32)) -> u32| x.iter().map(f).cmp(y.iter().map(f));
    by(|k| k.0).then_with(|| by(|k| k.1)).then_with(|| by(|k| k.2))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn turkish_order() {
        let mut l = vec!["zeytin", "Şeker", "İnek", "ısı", "iz", "çay", "Cam", "10.pdf", "2.pdf", "_a", "cam", "şarap", "su"];
        l.sort_by(|a, b| compare(a, b, true));
        assert_eq!(l, ["_a", "2.pdf", "10.pdf", "cam", "Cam", "çay", "ısı", "İnek", "iz", "su", "şarap", "Şeker", "zeytin"]);
    }
}
