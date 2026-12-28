//! Araçlar. Her biri belgeyi değiştirir, yeni belge açar ya da rapor verir.
pub mod baglam;
pub mod belge_disi;
mod ek;
mod form;
pub mod liste;
mod not;
mod sayfa;
mod standart;
mod tarama;
mod toplu;
use crate::ileti::hata;
use baglam::{Baglam, Cikti, text};

pub fn run(id: &str, c: &Baglam) -> Cikti {
    let Some(t) = liste::find(id) else { return hata("Geçersiz araç.") };
    if !t.free { c.doc()?; }
    for f in &t.fields {
        if !liste::visible(f, &c.v) { continue }
        let v = &c.v[&f.key[..]];
        if f.required && v.as_array().map_or_else(|| text(v).trim().is_empty(), |a| a.is_empty()) { return hata(format!("“{}” boş bırakılamaz.", f.label)) }
        if f.kind == "number" {
            let n = c.num(&f.key)?;
            let (a, b) = (f.min.unwrap_or(f64::NEG_INFINITY), f.max.unwrap_or(f64::INFINITY));
            if n < a || n > b { return hata(if b.is_infinite() { format!("“{}” en az {a} olmalı.", f.label) } else { format!("“{}” {a} ile {b} arasında olmalı.", f.label) }) }
        }
    }
    [sayfa::run, belge_disi::run, tarama::run, not::run, form::run, standart::run, ek::run, toplu::run].iter().find_map(|f| f(id, c)).unwrap_or_else(|| hata("Geçersiz araç."))
}
