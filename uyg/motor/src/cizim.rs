//! Teknik çizim bilgileri: katmanlar, belgede yazılı ölçek, coğrafi konum.
use crate::agac::{self, Agac, dict, name};
use crate::belge::{R, Rect, fail, round};
use crate::duzen::trim;
use crate::pdfium::Api;
use lopdf::{Object, ObjectId};
use serde::Serialize;

#[derive(Serialize)]
pub struct Layer { index: usize, name: String, on: bool, locked: bool }
#[derive(Serialize)]
struct Known { x: f64, y: f64, lat: f64, lon: f64 }
#[derive(Serialize)]
struct Region { rect: Rect, known: Vec<Known> }
#[derive(Serialize)]
struct Boxed { kind: &'static str, rect: Rect }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageFacts { per: Option<f64>, unit: Option<&'static str>, user_unit: f64, regions: Vec<Region>, boxes: Vec<Boxed> }
#[derive(Serialize)]
pub struct Drawing { layers: Vec<Layer>, pages: Vec<PageFacts> }

fn refs(a: &Agac, d: &lopdf::Dictionary, k: &str) -> Vec<ObjectId> { a.list(d, k).map_or(vec![], |l| l.iter().filter_map(|o| o.as_reference().ok()).collect()) }
fn groups(a: &Agac) -> Vec<ObjectId> { a.dict(a.root(), "OCProperties").map_or(vec![], |o| refs(a, o, "OCGs")) }
fn layers(a: &Agac) -> Vec<Layer> {
    let empty = lopdf::Dictionary::new();
    let view = a.dict(a.root(), "OCProperties").and_then(|o| a.dict(o, "D")).unwrap_or(&empty);
    let [on, off, locked] = ["ON", "OFF", "Locked"].map(|k| refs(a, view, k));
    let base = a.name(view, "BaseState") == "OFF";
    groups(a).iter().enumerate().map(|(index, r)| Layer { index, name: a.d.get_dictionary(*r).map(|d| a.text(d, "Name")).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| format!("Katman {}", index + 1)), on: on.contains(r) || !base && !off.contains(r), locked: locked.contains(r) }).collect()
}
fn unit(s: &str) -> Option<(&'static str, f64)> { Some(match trim(s).to_lowercase().as_str() { "mm" => ("mm", 1.0), "cm" => ("cm", 10.0), "m" => ("m", 1000.0), "km" => ("km", 1e6), "in" | "\"" => ("inç", 25.4), "ft" | "'" => ("ft", 304.8), _ => return None }) }
fn facts(a: &Agac, id: ObjectId) -> PageFacts {
    let page = a.page(id);
    let user_unit = a.num(page, "UserUnit").filter(|v| *v != 0.0).unwrap_or(1.0);
    let mut out = PageFacts { per: None, unit: None, user_unit, regions: vec![], boxes: vec![] };
    for (kind, key) in [("crop", "CropBox"), ("bleed", "BleedBox"), ("trim", "TrimBox"), ("art", "ArtBox")] {
        if !page.has(key.as_bytes()) { continue }
        let b = a.box_of(id, key);
        out.boxes.push(Boxed { kind, rect: a.seen_rect(id, (b.x, b.y), (b.x + b.w, b.y + b.h)) });
    }
    for port in a.list(page, "VP").into_iter().flatten().filter_map(|o| dict(a.at(o))) {
        let Some(m) = a.dict(port, "Measure") else { continue };
        let [p, q, r, s] = a.numbers(port, "BBox")[..] else { continue };
        if [p, q, r, s].iter().any(|v| v.is_nan()) { continue }
        let (x0, y0, x1, y1) = (p.min(r), q.min(s), p.max(r), q.max(s));
        if a.name(m, "Subtype") == "GEO" {
            let (g, l) = (a.numbers(m, "GPTS"), a.numbers(m, "LPTS"));
            let l = if l.is_empty() { vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0] } else { l };
            let known: Vec<Known> = g.chunks_exact(2).zip(l.chunks_exact(2)).filter(|(g, l)| !g.iter().chain(*l).any(|v| v.is_nan())).map(|(g, l)| { let (x, y) = a.to_seen(id, x0 + l[0] * (x1 - x0), y0 + l[1] * (y1 - y0)); Known { x, y, lat: g[0], lon: g[1] } }).collect();
            if known.len() >= 3 { out.regions.push(Region { rect: a.seen_rect(id, (x0, y0), (x1, y1)), known }) }
        } else if out.per.is_none() {
            let step = |k: &str| a.list(m, k).and_then(|l| dict(a.at(l.first()?))).map(|f| (a.num(f, "C").unwrap_or(1.0), unit(&a.text(f, "U"))));
            let (x, d) = (step("X"), step("D"));
            let factor = x.map_or(0.0, |x| x.0) * d.map_or(1.0, |d| d.0);
            if let Some((u, mm)) = d.and_then(|d| d.1).or(x.and_then(|x| x.1)) && factor > 0.0 { out.unit = Some(u); out.per = Some(round(factor * mm / (25.4 / 72.0 * user_unit) * 1e4) / 1e4) }
        }
    }
    out
}
pub fn drawing(m: &'static Api, bytes: &[u8]) -> R<Drawing> {
    let a = Agac::load(m, bytes)?;
    Ok(Drawing { layers: layers(&a), pages: a.pages().into_iter().map(|p| facts(&a, p)).collect() })
}
pub fn set_layers(m: &'static Api, bytes: &[u8], mut on: Vec<bool>) -> R<Vec<u8>> {
    let mut a = Agac::load(m, bytes)?;
    let (all, now) = (groups(&a), layers(&a));
    if all.is_empty() { return fail("Bu belgede katman yok.") }
    on.resize(all.len(), false);
    for l in &now { if l.locked { on[l.index] = l.on } }
    let pick = |v: bool| Object::Array(all.iter().zip(&on).filter(|x| *x.1 == v).map(|x| Object::Reference(*x.0)).collect());
    let changed: Vec<ObjectId> = all.iter().enumerate().filter(|(i, _)| on[*i] != now[*i].on).map(|x| *x.1).collect();
    let oc = a.dict(a.root(), "OCProperties").unwrap();
    // Ekranda görünürlüğü kendiliğinden belirleyen kural kullanıcının seçimini ezmesin.
    let mut view = a.dict(oc, "D").cloned().unwrap_or_default();
    let auto: Option<Vec<Object>> = a.list(&view, "AS").map(|l| l.iter().map(|o| match dict(a.at(o)) { Some(r) if name(a.get(r, "Event")) == "View" => { let mut r = r.clone(); let left = refs(&a, &r, "OCGs").into_iter().filter(|x| !changed.contains(x)).map(Object::Reference).collect(); r.set("OCGs", Object::Array(left)); r.into() } _ => o.clone() }).collect());
    if let Some(l) = auto { view.set("AS", Object::Array(l)) }
    view.set("ON", pick(true)); view.set("OFF", pick(false));
    if let Some(d) = a.inner_mut(&agac::yol(["OCProperties"])) { d.set("D", view) }
    a.finish(m)
}
