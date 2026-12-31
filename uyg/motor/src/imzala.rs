//! Belgeye imza alanı ve doğrulama verisi ekler. Özgün baytlara dokunulmaz; her şey dosyanın sonuna yazılır.
use crate::agac::{Agac, dict, list};
use crate::belge::Rect;
use crate::iptal::Kanit;
use crate::katman::embed;
use crate::oku::{Dosya, Oku, write};
use crate::sertifika::{Hata, R, ic, say};
use crate::yaz::{Nesneler, n};
use lopdf::{Dictionary, Object, ObjectId, StringFormat};
use std::collections::BTreeSet;

pub struct Alan<'a> { pub page: usize, pub rect: Rect, pub image: &'a [u8], pub name: &'a str, pub reason: &'a str, pub certify: i32 }
fn hex(s: &str) -> String { let mut o = vec![]; write(&crate::agac::say(s), &mut o); String::from_utf8(o).unwrap() }
fn random(k: usize) -> R<String> { let mut b = vec![0; k]; getrandom::fill(&mut b).map_err(|_| ic("rastgele sayı"))?; Ok(b.iter().map(|x| format!("{x:02x}")).collect()) }
fn rebuild() -> Hata { Hata::Say("REBUILD".into()) }
fn open(pdf: &[u8]) -> R<(Agac, u32)> {
    let d = Dosya::scan(pdf).ok_or_else(rebuild)?;
    if d.trailer.has(b"Encrypt") { return say("Parolalı belgeler henüz imzalanamıyor. Belgenin parolasız bir kopyasını imzala.") }
    let last = d.last();
    Ok((d.tree().ok_or_else(rebuild)?, last))
}
/// Diziye imza kutusunu ekler. Dizi ayrı bir nesneyse o, değilse içinde durduğu nesne değişmiş sayılır. `inside`: dizinin sahibi, nesnenin içindeki sözlüktür.
fn append(a: &mut Agac, owner: ObjectId, inside: Option<&str>, key: &str, widget: &Object, touched: &mut BTreeSet<ObjectId>) -> Option<()> {
    fn part<'a>(o: &'a mut Object, inside: Option<&str>) -> Option<&'a mut Dictionary> { let d = o.as_dict_mut().ok()?; match inside { Some(k) => d.get_mut(k.as_bytes()).ok()?.as_dict_mut().ok(), None => Some(d) } }
    let d = part(a.d.objects.get_mut(&owner)?, inside)?;
    if let Some(Object::Array(l)) = d.get_mut(key.as_bytes()).ok() { l.push(widget.clone()); touched.insert(owner); return Some(()) }
    if let Some(id) = d.get(key.as_bytes()).ok().and_then(|o| o.as_reference().ok()) && let Some(Object::Array(l)) = a.d.objects.get_mut(&id) { l.push(widget.clone()); touched.insert(id); return Some(()) }
    part(a.d.objects.get_mut(&owner)?, inside)?.set(key, Object::Array(vec![widget.clone()]));
    touched.insert(owner);
    Some(())
}
/// Eklenmiş ama henüz imzalanmamış belge: `open`, imzanın yazılacağı yer.
pub struct Hazir { pub out: Vec<u8>, pub open: usize, pub size: usize, pub digest: Vec<u8> }
/// Özgün baytların sonuna imza alanı ekler ve kapsanan baytların özetini verir.
pub fn prepare(pdf: &[u8], f: &Alan, size: usize) -> R<Hazir> {
    let (mut a, last) = open(pdf)?;
    let root = a.d.trailer.get(b"Root").and_then(Object::as_reference).map_err(|_| rebuild())?;
    // Belgeyi onaylayan önceki bir imza her değişikliği yasaklamış olabilir (DocMDP, P=1).
    let mdp = a.dict(a.root(), "Perms").and_then(|p| a.dict(p, "DocMDP"));
    let level = mdp.and_then(|m| a.num(a.dict(dict(a.at(a.list(m, "Reference")?.first()?))?, "TransformParams")?, "P"));
    if level == Some(1.0) { return say("Bu belge değişikliğe kapatılarak imzalanmış; yeni imza eklenemez.") }
    if f.certify > 0 && a.d.objects.values().any(|o| dict(o).is_some_and(|d| d.has(b"ByteRange"))) { return say("Onay imzası belgedeki ilk imza olmalı. Bu belge daha önce imzalanmış.") }

    let page = *a.pages().get(f.page).ok_or_else(rebuild)?;
    let (turn, b, r) = (a.turn(page), a.crop(page), f.rect);
    let point = |x: f64, y: f64| match turn { 90 => (b.x + y, b.y + x), 180 => (b.x + b.w - x, b.y + y), 270 => (b.x + b.w - y, b.y + b.h - x), _ => (b.x + x, b.y + b.h - y) };
    let (p, q) = (point(r.x, r.y), point(r.x + r.w, r.y + r.h));

    let mut o = Nesneler::after(last as usize);
    let image = embed(&mut o, f.image).map_err(|e| Hata::Say(e.message))?;
    let (cos, sin) = match turn { 90 => (0, 1), 180 => (-1, 0), 270 => (0, -1), _ => (1, 0) };
    let (w, h) = (n(r.w), n(r.h));
    let look = o.stream(&format!("/Type/XObject/Subtype/Form/BBox[0 0 {w} {h}]/Matrix[{cos} {sin} {} {cos} 0 0]/Resources<</XObject<</Im {} 0 R>>>>", -sin, image.id), format!("q {w} 0 0 {h} 0 0 cm {}/Im Do Q", image.turn).as_bytes());
    let now = chrono::Local::now();
    let zone = now.offset().local_minus_utc() / 60;
    let date = format!("D:{}{}{:02}'{:02}'", now.format("%Y%m%d%H%M%S"), if zone < 0 { '-' } else { '+' }, zone.abs() / 60, zone.abs() % 60);
    let reason = if f.reason.is_empty() { String::new() } else { format!("/Reason{}", hex(f.reason)) };
    let certify = if f.certify > 0 { format!("/Reference[<</Type/SigRef/TransformMethod/DocMDP/TransformParams<</Type/TransformParams/P {}/V/1.2>>>>]", f.certify) } else { String::new() };
    let sig = o.add(format!("<</Type/Sig/Filter/Adobe.PPKLite/SubFilter/ETSI.CAdES.detached/ByteRange[0 {HOLE}]/Contents<{}>/M({date})/Name{}{reason}{certify}>>", "0".repeat(size * 2), hex(f.name)));
    let widget = o.add(format!("<</Type/Annot/Subtype/Widget/FT/Sig/T(Imza-{})/V {sig} 0 R/F 132/Rect[{} {} {} {}]/P {} {} R/MK<</R {turn}>>/AP<</N {look} 0 R>>>>", random(4)?, n(p.0.min(q.0)), n(p.1.min(q.1)), n(p.0.max(q.0)), n(p.1.max(q.1)), page.0, page.1));
    let widget = Object::Reference((widget as u32, 0));

    let mut touched = BTreeSet::new();
    append(&mut a, page, None, "Annots", &widget, &mut touched).ok_or_else(rebuild)?;
    let raw = a.root().get(b"AcroForm").ok().cloned();
    let form = raw.as_ref().and_then(|o| o.as_reference().ok()).filter(|id| a.d.get_dictionary(*id).is_ok());
    if form.is_none() && raw.as_ref().and_then(dict).is_none() { a.root_mut().set("AcroForm", Object::Dictionary(crate::agac::obj([("Fields", Object::Array(vec![]))]))) }
    let (owner, inside) = form.map_or((root, Some("AcroForm")), |id| (id, None));
    append(&mut a, owner, inside, "Fields", &widget, &mut touched).ok_or_else(rebuild)?;
    let d = a.d.get_dictionary_mut(owner).map_err(|_| rebuild())?;
    if let Some(d) = if inside.is_some() { d.get_mut(b"AcroForm").ok().and_then(|o| o.as_dict_mut().ok()) } else { Some(d) } { d.set("SigFlags", 3) }
    touched.insert(owner);
    if f.certify > 0 {
        let mut perms = a.dict(a.root(), "Perms").cloned().unwrap_or_default();
        perms.set("DocMDP", Object::Reference((sig as u32, 0)));
        a.root_mut().set("Perms", Object::Dictionary(perms));
        touched.insert(root);
    }

    let mut out = add(pdf, &a, o, &touched)?;
    let find = |what: &[u8]| memchr::memmem::find(&out[pdf.len()..], what).map(|i| i + pdf.len()).ok_or_else(|| ic("İmza alanı yazılamadı"));
    let (open, hole) = (find(format!("<{}>", "0".repeat(size * 2)).as_bytes())?, find(HOLE.as_bytes())?);
    let close = open + size * 2 + 2;
    let text = format!("{open} {close} {}", out.len() - close);
    out[hole..hole + HOLE.len()].copy_from_slice(format!("{text:<0$}", HOLE.len()).as_bytes());
    let digest = crate::sertifika::Ozet::Sha256.hash(&[&out[..open], &out[close..]]);
    Ok(Hazir { out, open, size, digest })
}
const HOLE: &str = "9999999999 9999999999 9999999999";
pub fn fill(mut h: Hazir, cms: &[u8]) -> R<Vec<u8>> {
    if cms.len() > h.size { return Err(ic("İmza ayrılan alana sığmadı")) }
    let text: String = cms.iter().map(|b| format!("{b:02x}")).collect();
    h.out[h.open + 1..h.open + 1 + text.len()].copy_from_slice(text.as_bytes());
    Ok(h.out)
}
/// Sertifikaları ve iptal bilgisini belgeye ekler (PAdES B-LT); kurum adresleri kapansa da imza doğrulanabilir.
pub fn add_validation(pdf: &[u8], ev: &Kanit) -> R<Vec<u8>> {
    let (mut a, last) = open(pdf)?;
    let mut o = Nesneler::after(last as usize);
    let mut d = a.dict(a.root(), "DSS").cloned().unwrap_or_default();
    d.set("Type", Object::Name(b"DSS".to_vec()));
    for (k, l) in [("Certs", &ev.certs), ("OCSPs", &ev.ocsps), ("CRLs", &ev.crls)] {
        if l.is_empty() { continue }
        let mut all = d.get(k.as_bytes()).ok().and_then(|x| list(a.at(x))).cloned().unwrap_or_default();
        all.extend(l.iter().map(|b| Object::Reference((o.packed("", &b.0) as u32, 0))));
        d.set(k, Object::Array(all));
    }
    let mut b = vec![];
    write(&Object::Dictionary(d), &mut b);
    let id = o.add(b);
    a.root_mut().set("DSS", Object::Reference((id as u32, 0)));
    let root = a.d.trailer.get(b"Root").and_then(Object::as_reference).map_err(|_| rebuild())?;
    add(pdf, &a, o, &BTreeSet::from([root]))
}
/// Yeni ve değişen nesneleri, önceki tabloyla aynı türde bir çapraz başvuru tablosuyla sona yazar.
pub fn add(pdf: &[u8], a: &Agac, new: Nesneler, touched: &BTreeSet<ObjectId>) -> R<Vec<u8>> {
    let tail = pdf.len().saturating_sub(2048);
    let prev = (|| {
        let mut o = Oku::at(pdf, tail + memchr::memmem::rfind(&pdf[tail..], b"startxref")? + 9);
        o.skip();
        let v = o.digits()? as usize;
        // Sonrasında yalnızca dosya sonu imi olabilir.
        o.skip();
        (o.i >= pdf.len() && v < pdf.len()).then_some(v)
    })().ok_or_else(rebuild)?;
    let mut at = Oku::at(pdf, prev);
    while pdf.get(at.i).is_some_and(|c| crate::oku::space(*c)) { at.i += 1 }
    let table = at.word("xref");
    if !table && at.head().is_none() { return Err(rebuild()) }

    let next = new.len() + 1;
    let mut list: Vec<(u32, u16, Vec<u8>)> = touched.iter().map(|id| { let mut b = vec![]; write(&a.d.objects[id], &mut b); (id.0, id.1, b) }).chain(new.into_list().into_iter().map(|(i, b)| (i as u32, 0, b))).collect();
    list.sort_by_key(|x| x.0);
    // Yer baştan ayrılır; büyürken belge kadar boş yer ayrılmasın.
    let mut out = Vec::with_capacity(pdf.len() + list.iter().map(|x| x.2.len() + 96).sum::<usize>() + 4096);
    out.extend_from_slice(pdf);
    if out.last() != Some(&10) { out.push(10) }
    let mut entries = vec![];
    for (i, g, b) in list { entries.push((i, g, out.len())); out.extend(format!("{i} {g} obj\n").bytes()); out.extend(b); out.extend(b"\nendobj\n") }
    let start = out.len();
    let mut t = Dictionary::new();
    t.set("Size", if table { next } else { next + 1 } as i64);
    t.set("Root", a.d.trailer.get(b"Root").unwrap().clone());
    t.set("Prev", prev as i64);
    let first = a.d.trailer.get(b"ID").ok().and_then(|o| crate::agac::list(a.at(o))?.first().cloned());
    let fresh = || -> R<Object> { let mut b = vec![0; 16]; getrandom::fill(&mut b).map_err(|_| ic("rastgele sayı"))?; Ok(Object::String(b, StringFormat::Hexadecimal)) };
    t.set("ID", Object::Array(vec![match first { Some(f) => f, None => fresh()? }, fresh()?]));
    for k in ["Info", "Encrypt"] { if let Ok(i) = a.d.trailer.get(k.as_bytes()) { t.set(k, i.clone()) } }
    if !table { entries.push((next as u32, 0, start)) }
    let mut runs: Vec<Vec<(u32, u16, usize)>> = vec![];
    for e in &entries { match runs.last_mut() { Some(r) if r[r.len() - 1].0 + 1 == e.0 => r.push(*e), _ => runs.push(vec![*e]) } }
    if table {
        out.extend(b"xref\n");
        for r in &runs { out.extend(format!("{} {}\n", r[0].0, r.len()).bytes()); for e in r { out.extend(format!("{:010} {:05} n\r\n", e.2, e.1).bytes()) } }
        out.extend(b"trailer\n");
        write(&Object::Dictionary(t), &mut out);
    } else {
        let body: Vec<u8> = entries.iter().flat_map(|e| [&[1u8][..], &(e.2 as u64).to_be_bytes()[3..], &e.1.to_be_bytes()].concat()).collect();
        t.set("Type", Object::Name(b"XRef".to_vec()));
        t.set("W", Object::Array(vec![1.into(), 5.into(), 2.into()]));
        t.set("Index", Object::Array(runs.iter().flat_map(|r| [Object::Integer(r[0].0 as i64), Object::Integer(r.len() as i64)]).collect()));
        t.set("Length", body.len() as i64);
        out.extend(format!("{next} 0 obj\n").bytes());
        write(&Object::Dictionary(t), &mut out);
        out.extend(b"\nstream\n");
        out.extend(body);
        out.extend(b"\nendstream\nendobj");
    }
    out.extend(format!("\nstartxref\n{start}\n%%EOF\n").bytes());
    Ok(out)
}
