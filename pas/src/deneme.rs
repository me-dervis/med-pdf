//! Rust hattının testleri. `pas/dene.sh` derler ve çalıştırır.
#![allow(dead_code)]
mod ag;
mod formul;
mod okur;
mod oturum;
mod resim;
mod yazi;
use formul::{Parca, Tire, formulas};
use resim::Yer;
use yazi::{Ham, Harf, Tip, misread};

type T = (&'static str, f64, f64, f64, usize, f64, f64);
fn t(text: &'static str, x: f64, y: f64, w: f64, line: usize) -> T { (text, x, y, w, line, 0.8, 10.0) }
fn tokens(l: &[T]) -> Vec<Parca<'_>> { l.iter().map(|q| Parca { text: q.0, ink: Yer { x: q.1, y: q.2, w: q.3, h: q.6 }, slant: q.5, line: q.4, sure: true }).collect() }
/// Formül sayılmayıp yazıya çevrilen parçalar.
fn run(l: &[T], bars: &[Tire], walls: &[Tire]) -> Vec<&'static str> {
    let k = tokens(l);
    let zones = formulas(&k, &k.iter().map(|q| q.ink).collect::<Vec<_>>(), bars, walls);
    l.iter().filter(|q| !zones.iter().any(|z| q.1 + q.3 / 2.0 > z.x && q.1 + q.3 / 2.0 < z.x + z.w && q.2 + 5.0 > z.y && q.2 + 5.0 < z.y + z.h)).map(|q| q.0).collect()
}
fn names(l: &[T]) -> Vec<&'static str> { l.iter().map(|q| q.0).collect() }
fn both(a: &[T], b: &[T]) -> Vec<T> { [a, b].concat() }

/// Formüller görüntü olarak kalır; çizgili tablo ve altı çizili başlık yine çevrilir.
fn formula() {
    let prose = |y: f64, line: usize| -> Vec<T> { ["Saçılan", "fotonun", "enerjisi", "aşağıda", "verilmiştir"].into_iter().enumerate().map(|(i, s)| t(s, 20.0 + i as f64 * 60.0, y, 50.0, line)).collect() };
    let words = both(&prose(20.0, 1), &prose(110.0, 9));
    let equation = [("E", 100., 60., 7., 2, 1.4, 10.), ("kompozit", 108., 67., 24., 2, 0.8, 6.), ("=", 136., 63., 7., 2, 0.97, 5.), ("hv", 160., 50., 12., 3, 1.4, 10.), ("mc", 160., 70., 12., 4, 1.4, 10.), t("(5)", 300., 60., 14., 2)];
    assert_eq!(run(&both(&words, &equation), &[Tire { at: 65., a: 156., b: 176. }], &[]), [names(&words), vec!["(5)"]].concat());
    assert_eq!(run(&both(&words, &[("I", 100., 60., 5., 2, 1.5, 10.), ("=", 110., 63., 7., 2, 0.97, 5.), ("ab", 122., 60., 12., 2, 1.4, 10.)]), &[], &[]), names(&words));
    // Birim tablosunda harfler diktir; tablo satırlarının arasındaki çizgi kesir çizgisi değildir.
    let table = both(&words, &[t("1", 30., 50., 4., 2), t("m²", 40., 50., 14., 2), ("=", 60., 53., 7., 2, 0.97, 5.), t("10⁴", 72., 50., 16., 2), t("A", 50., 70., 8., 3), t("12", 120., 70., 10., 3), t("B", 50., 90., 8., 4), t("15", 120., 90., 10., 4)]);
    assert_eq!(run(&table, &[Tire { at: 85., a: 28., b: 150. }], &[Tire { at: 28., a: 65., b: 105. }, Tire { at: 100., a: 65., b: 105. }]), names(&table));
    let title = both(&words, &[t("Deney", 100., 50., 34., 2), t("Sonuçları", 138., 50., 50., 2), t("Birinci", 110., 66., 34., 3), t("bölüm", 148., 66., 30., 3)]);
    assert_eq!(run(&title, &[Tire { at: 61., a: 100., b: 188. }], &[]), names(&title));
}
/// Çizgisi harflere değen türev, paydasından tanınıp bütün olarak görüntü kalır.
fn derivative() {
    let word = |s, x: f64, y: f64, w: f64, line| -> T { (s, x, y, w, line, 1.0, 8.0) };
    let mut l: Vec<T> = ["Sıcaklık", "dağılımı", "aşağıdaki", "eşitlikle", "verilir"].into_iter().enumerate().map(|(i, s)| word(s, 20.0 + i as f64 * 45.0, 20.0, 40.0, 0)).collect();
    l.push(word("ax", 104., 62., 10., 1));
    let k = tokens(&l);
    let mut marks: Vec<Yer> = k.iter().map(|q| q.ink).collect();
    // Üstünde yazı olmayan aynı parça sıradan sözcüktür.
    assert!(formulas(&k, &marks, &[], &[]).is_empty());
    marks.push(Yer { x: 100., y: 50., w: 18., h: 10. });
    let z = formulas(&k, &marks, &[], &[]);
    assert_eq!(z.len(), 1);
    assert!(z[0].y <= 50.0 && z[0].y + z[0].h >= 70.0 && z[0].y > 30.0);
}
/// Yerine sığmayan sayı yanlış okunmuş sayılır, yazıya çevrilmez.
fn numbers() {
    let h = |w: f64| Harf { w, a: w, l: 0.0, r: 0.0, t: 0.7 };
    let m = Tip { known: [('.', h(0.3))].into(), none: h(0.55) };
    let word = |s: &str, line: u32, real: &str| -> Ham { let ink = Yer { x: 50., y: line as f64 * 20., w: real.chars().map(|c| if c == '.' { 0.3 } else { 0.55 }).sum::<f64>() * 10., h: 7. }; Ham { text: s.into(), conf: 90., ink, cover: ink, base: line as f64 * 20. + 7., line, area: 10., slant: 1., ..Default::default() } };
    let mut raw: Vec<Ham> = ["0.09", "0.14", "3.0", "0.17", "9.2", "11.5", "0.65", "0.88", "5.0"].iter().enumerate().map(|(i, s)| word(s, i as u32, s)).collect();
    raw.push(word("857", 10, "8.2")); raw.push(word("0.165", 11, "0.16"));
    assert_eq!(misread(&raw, &m).iter().map(|&i| raw[i].text.as_str()).collect::<Vec<_>>(), ["857", "0.165"]);
}
#[unsafe(no_mangle)]
pub extern "C" fn pas_dene() -> i32 {
    let mut bad = 0;
    for (name, f) in [("formul", formula as fn()), ("turev", derivative), ("sayi", numbers), ("ters kutu", okur::ters_kutu), ("ham sayfa", oturum::gidip_gelme)] { let ok = std::panic::catch_unwind(f).is_ok(); println!("{} {name}", if ok { "gecti" } else { "KALDI" }); bad += !ok as i32 }
    bad
}
