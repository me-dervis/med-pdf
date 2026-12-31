//! Belgeye form alanı ekler ve siler. Hesaplar, öteki PDF programlarının da bildiği AFSimple_Calculate kalıbıyla yazılır.
use crate::agac::{self, Agac, ascii, dict, n, nums, obj, say, text};
use crate::belge::{R, Rect, fail};
use crate::pdfium::Api;
use crate::yaz::{self, FieldStyle, Nesneler, Yazi};
use lopdf::{Dictionary, Object, ObjectId};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewField { kind: String, name: String, label: String, options: Vec<String>, value: String, required: bool, read_only: bool, multiline: bool, max: i64, size: f64, align: String, calc: String, of: Vec<String>, digits: i64 }
/// Ekranda görünen dikdörtgenin sayfanın döndürülmemiş koordinatındaki yeri.
fn place(a: &Agac, p: ObjectId, r: Rect) -> [f64; 4] {
    let b = a.crop(p);
    let (x, y, w, h) = match a.turn(p) { 90 => (b.x + r.y, b.y + r.x, r.h, r.w), 180 => (b.x + b.w - r.x - r.w, b.y + r.y, r.w, r.h), 270 => (b.x + b.w - r.y - r.h, b.y + b.h - r.x - r.w, r.h, r.w), _ => (b.x + r.x, b.y + b.h - r.y - r.h, r.w, r.h) };
    [x, y, x + w, y + h]
}
struct Alan { name: String, id: Option<ObjectId>, kind: String, flags: i64 }
/// Belgedeki alanlar tam adlarıyla.
fn fields(a: &Agac) -> Vec<Alan> {
    fn go(a: &Agac, l: &[Object], before: &str, kind: &str, flags: i64, deep: usize, out: &mut Vec<Alan>) {
        for o in l {
            let Some(d) = dict(a.at(o)) else { continue };
            let own = text(a.get(d, "T"));
            let name = [before, &own].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(".");
            let kind = Some(a.name(d, "FT")).filter(|s| !s.is_empty()).unwrap_or(kind.into());
            let flags = a.num(d, "Ff").map_or(flags, |v| v as i64);
            match a.list(d, "Kids").filter(|k| deep < 30 && k.iter().any(|o| dict(a.at(o)).is_some_and(|d| d.has(b"T")))) { Some(k) => go(a, k, &name, &kind, flags, deep + 1, out), None => out.push(Alan { name, id: o.as_reference().ok(), kind, flags }) }
        }
    }
    let mut out = vec![];
    if let Some(l) = a.dict(a.root(), "AcroForm").and_then(|f| a.list(f, "Fields")) { go(a, l, "", "", 0, 0, &mut out) }
    out
}
const RADIO: i64 = 1 << 15;
const EDGE: [u32; 3] = [89, 107, 97];
/// Başka bir belgenin nesnelerini alır.
fn take(a: &mut Agac, bytes: &[u8]) -> R<Object> {
    let Ok(d) = lopdf::Document::load_mem(bytes) else { return fail("Alan hazırlanamadı.") };
    let root = d.trailer.get(b"Root").cloned().unwrap_or(Object::Null);
    Ok(crate::fdf::copy(&d, &mut a.d, &root, &mut HashMap::new()))
}
/// Kutunun ya da yuvarlağın görünümü.
fn mark(w: f64, h: f64, turn: i32, round: bool, on: bool) -> lopdf::Stream {
    let (w, h) = if turn % 180 != 0 { (h, w) } else { (w, h) };
    let (fill, line) = (yaz::rgb([255; 3], "rg"), yaz::rgb(EDGE, "RG"));
    let circle = |r: f64| { let k = r * 0.5522848; let (x, y) = (w / 2.0, h / 2.0); let p = |v: [f64; 6]| v.iter().map(|q| yaz::n(*q)).collect::<Vec<_>>().join(" "); format!("{} {} m {} c {} c {} c {} c ", yaz::n(x - r), yaz::n(y), p([x - r, y + k, x - k, y + r, x, y + r]), p([x + k, y + r, x + r, y + k, x + r, y]), p([x + r, y - k, x + k, y - r, x, y - r]), p([x - k, y - r, x - r, y - k, x - r, y])) };
    let half = (w.min(h) - 1.0) / 2.0;
    let mut s = if round { format!("{fill}{line}1 w {}B ", circle(half)) } else { format!("{fill}{line}1 w 0.5 0.5 {} {} re B ", yaz::n(w - 1.0), yaz::n(h - 1.0)) };
    if on && round { s += &format!("0 0 0 rg {}f", circle(half * 0.45)) }
    if on && !round { let q = |x: f64, y: f64| format!("{} {}", yaz::n(w / 2.0 + x * half), yaz::n(h / 2.0 + y * half)); s += &format!("0 0 0 RG 1.5 w {} m {} l {} l S", q(-0.62, 0.02), q(-0.22, -0.44), q(0.62, 0.5)) }
    let m = match turn { 90 => [0.0, 1.0, -1.0, 0.0, h, 0.0], 180 => [-1.0, 0.0, 0.0, -1.0, w, h], 270 => [0.0, -1.0, 1.0, 0.0, 0.0, w], _ => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0] };
    agac::packed(obj([("Type", n("XObject")), ("Subtype", n("Form")), ("BBox", nums(&[0.0, 0.0, w, h])), ("Matrix", nums(&m))]), s)
}
pub fn add_field(m: &'static Api, bytes: &[u8], index: usize, rect: Rect, f: NewField) -> R<Vec<u8>> {
    let mut a = Agac::load(m, bytes)?;
    let Some(p) = a.pages().get(index).copied() else { return fail("Sayfa bulunamadı.") };
    let all = fields(&a);
    let had = all.iter().find(|x| x.name == f.name);
    let radio = f.kind == "radio";
    if had.is_some() && !radio { return fail("Bu adla bir alan zaten var. Başka bir ad yaz.") }
    if had.is_some_and(|x| x.kind != "Btn" || x.flags & RADIO == 0 || x.id.is_none()) { return fail("Bu adla bir alan zaten var.") }
    if f.name.is_empty() || f.name.starts_with('.') || f.name.ends_with('.') || f.name.contains("..") { return fail("Alan adı nokta ile başlayamaz ya da bitemez.") }
    if all.iter().any(|x| x.name.starts_with(&format!("{}.", f.name)) || f.name.starts_with(&format!("{}.", x.name))) { return fail("Bu ad, var olan bir alan grubunun adıyla çakışıyor.") }
    if !f.calc.is_empty() {
        if f.of.is_empty() { return fail("Hesaba girecek alanların adını yaz.") }
        let missing: Vec<&str> = f.of.iter().filter(|x| !all.iter().any(|y| y.name == **x)).map(String::as_str).collect();
        if !missing.is_empty() { return fail(format!("Bu alanlar formda yok: {}", missing.join(", "))) }
        if !["SUM", "PRD", "AVG", "MIN", "MAX"].contains(&&*f.calc) { return fail("Bu hesap türü bilinmiyor.") }
    }
    // Aynı gruptaki düğmelerin iç adları ve okunur değerleri.
    let group = had.and_then(|x| x.id);
    let states: Vec<String> = group.map_or(vec![], |id| kids(&a, id)).iter().map(|k| a.dict(k, "AP").and_then(|x| a.dict(x, "N")).into_iter().flat_map(|x| x.iter()).map(|(k, _)| String::from_utf8_lossy(k).into_owned()).find(|k| k != "Off").unwrap_or_default()).collect();
    let opt: Option<Vec<String>> = group.and_then(|id| a.d.get_dictionary(id).ok()).and_then(|g| a.list(g, "Opt")).map(|l| l.iter().map(|o| text(a.at(o))).collect());
    let mut values = opt.clone().unwrap_or_else(|| states.clone());
    if radio && values.contains(&f.value) { return fail("Bu gruptaki bir seçenek zaten bu değeri taşıyor.") }
    values.push(f.value.clone());
    // İç ad yalnızca İngilizce harflerle güvenle okunur; Türkçe değer `Opt` dizisine yazılır.
    let coded = radio && (opt.is_some() || !f.value.is_ascii());
    let turn = a.turn(p);
    let at = place(&a, p, rect);
    let (w, h) = (at[2] - at[0], at[3] - at[1]);
    let mut mk = obj([("BC", nums(&EDGE.map(|c| (c as f64 / 255.0 * 1e4).round() / 1e4))), ("BG", nums(&[1.0, 1.0, 1.0]))]);
    if turn != 0 { mk.set("R", turn as i64) }
    let mut d = obj([("Type", n("Annot")), ("Subtype", n("Widget")), ("Rect", nums(&at)), ("F", Object::Integer(4)), ("P", Object::Reference(p)), ("BS", obj([("W", Object::Integer(1)), ("S", n("S"))]).into()), ("MK", mk.into())]);
    let mut flags = 0i64;
    let mut own = Dictionary::new();
    match &*f.kind {
        "checkbox" | "radio" => {
            if radio && f.value.is_empty() { return fail("Bu seçeneğin değerini yaz.") }
            let on = !radio && ["evet", "1", "x"].contains(&&*f.value.to_lowercase());
            let state = if coded { (states.len()..).map(|i| i.to_string()).find(|s| !states.contains(s)).unwrap() } else if radio { f.value.clone() } else { "Yes".into() };
            if coded { own.set("Opt", Object::Array(values.iter().map(|v| say(v)).collect())) }
            let look = [(state.as_str(), true), ("Off", false)].map(|(k, v)| { let s = a.add(mark(w, h, turn, radio, v)); (k.as_bytes().to_vec(), s) });
            d.set("AP", obj([("N", look.into_iter().collect::<Dictionary>().into())]));
            d.set("AS", n(if on { "Yes" } else { "Off" }));
            own.set("FT", n("Btn")); own.set("V", n(if on { "Yes" } else { "Off" }));
            if radio { flags |= RADIO | 1 << 14 }
        }
        "text" => {
            own.set("FT", n("Tx"));
            if f.multiline { flags |= 1 << 12 }
            if f.max > 0 { own.set("MaxLen", f.max) }
            if !f.value.is_empty() && f.calc.is_empty() {
                if f.max > 0 && f.value.encode_utf16().count() as i64 > f.max { return fail("İlk değer, en çok harf sayısını aşıyor.") }
                own.set("V", say(&f.value))
            }
            own.set("Q", match &*f.align { "center" => 1i64, "right" => 2, _ => 0 });
        }
        _ => {
            if f.options.is_empty() { return fail("Seçenekleri yaz; her satıra bir tane.") }
            if !f.value.is_empty() && !f.options.contains(&f.value) { return fail("İlk değer, seçeneklerden biri olmalı.") }
            own.set("FT", n("Ch"));
            if f.kind == "combo" { flags |= 1 << 17 }
            own.set("Opt", Object::Array(f.options.iter().map(|o| say(o)).collect()));
            if !f.value.is_empty() { own.set("V", say(&f.value)) }
        }
    }
    if f.required { flags |= 2 }
    if f.read_only || !f.calc.is_empty() { flags |= 1 }
    if flags != 0 { own.set("Ff", flags) }
    if !f.label.is_empty() { own.set("TU", say(&f.label)) }
    let written = !["checkbox", "radio"].contains(&&*f.kind);
    let root = if a.dict(a.root(), "AcroForm").is_some() { None } else { Some(a.add(obj([("Fields", Object::Array(vec![]))]))) };
    if let Some(r) = root { a.root_mut().set("AcroForm", r) }
    if written {
        let shown = if f.calc.is_empty() { f.value.as_str() } else { "" };
        let style = FieldStyle { size: f.size, align: match &*f.align { "center" => 1, "right" => 2, _ => 0 }, background: Some([255; 3]), border: Some(EDGE), border_width: 1.0, multiline: f.multiline, options: (f.kind == "list").then(|| f.options.clone()), ..Default::default() };
        let look = yaz::field_look(shown, w, h, turn, &style)?;
        let look = form_of(&mut a, &look)?;
        d.set("AP", obj([("N", look)]));
        // Yazı tipi, başka programların alanı yeniden çizerken kullanması için forma da konur.
        let used = Yazi::new(false);
        used.hex("ABCÇDEFGĞHIİJKLMNOÖPQRSŞTUÜVWXYZabcçdefgğhıijklmnoöpqrsştuüvwxyz0123456789 .,:;!?'\"()[]{}<>/\\|-_+*=%&@#$€₺~^`´’“”–…°²³×÷");
        let mut o = Nesneler::default();
        let Some(id) = used.embed(&mut o)? else { return fail("Yazı tipi hazırlanamadı.") };
        let font = take(&mut a, &o.file(id))?;
        let mut res = a.dict(a.root(), "AcroForm").and_then(|x| a.dict(x, "DR")).cloned().unwrap_or_default();
        let mut fonts = a.dict(&res, "Font").cloned().unwrap_or_default();
        if !fonts.has(b"MPArimo") { fonts.set("MPArimo", font); res.set("Font", fonts); if let Some(x) = a.inner_mut(&agac::yol(["AcroForm"])) { x.set("DR", res) } }
        own.set("DA", ascii(&format!("0 0 0 rg /MPArimo {} Tf", yaz::n(f.size.max(0.0)))));
    }
    if !f.calc.is_empty() {
        let js = |s: String| -> Object { obj([("S", n("JavaScript")), ("JS", say(&s))]).into() };
        let of = f.of.iter().map(|x| serde_json::to_string(x).unwrap_or_default()).collect::<Vec<_>>().join(", ");
        own.set("AA", obj([("C", js(format!("AFSimple_Calculate(\"{}\", new Array({of}));", f.calc))), ("F", js(format!("AFNumber_Format({}, 2, 0, 0, \"\", true);", f.digits))), ("K", js(format!("AFNumber_Keystroke({}, 2, 0, 0, \"\", true);", f.digits)))]));
    }
    let widget = if let Some(id) = group {
        d.set("Parent", Object::Reference(id));
        let r = a.add(d);
        let parent = a.d.get_dictionary(id).map(|g| a.list(g, "Kids").cloned()).ok().flatten();
        let Some(mut l) = parent else { return fail("Bu seçenek grubu genişletilemedi.") };
        l.push(r.clone());
        let g = a.d.get_dictionary_mut(id).unwrap();
        g.set("Kids", Object::Array(l));
        let old = g.get(b"Ff").and_then(Object::as_i64).unwrap_or(0);
        g.set("Ff", old | flags);
        if let Ok(o) = own.get(b"Opt") { g.set("Opt", o.clone()) }
        r
    } else {
        // Noktalı ad, iç içe alan gruplarıdır.
        let parts: Vec<&str> = f.name.split('.').collect();
        own.set("T", say(parts[parts.len() - 1]));
        let (field, widget) = if radio { let g = a.d.new_object_id(); d.set("Parent", Object::Reference(g)); let r = a.add(d); own.set("Kids", Object::Array(vec![r.clone()])); a.d.set_object(g, own); (Object::Reference(g), r) } else { d.extend(&own); let r = a.add(d); (r.clone(), r) };
        hang(&mut a, &parts[..parts.len() - 1], field.clone())?;
        if !f.calc.is_empty() {
            let mut order = a.dict(a.root(), "AcroForm").and_then(|x| a.list(x, "CO")).cloned().unwrap_or_default();
            order.push(field);
            if let Some(x) = a.inner_mut(&agac::yol(["AcroForm"])) { x.set("CO", Object::Array(order)) }
        }
        widget
    };
    let mut l = a.list(a.page(p), "Annots").cloned().unwrap_or_default();
    l.push(widget);
    a.page_mut(p).set("Annots", Object::Array(l));
    a.finish(m)
}
fn kids(a: &Agac, id: ObjectId) -> Vec<&Dictionary> { a.d.get_dictionary(id).ok().and_then(|d| a.list(d, "Kids")).map_or(vec![], |l| l.iter().filter_map(|o| dict(a.at(o))).collect()) }
/// Alanı üst gruplarının altına koyar; olmayan grup açılır.
fn hang(a: &mut Agac, groups: &[&str], field: Object) -> R<()> {
    let mut up: Option<ObjectId> = None;
    for g in groups {
        let list = match up { None => a.dict(a.root(), "AcroForm").and_then(|x| a.list(x, "Fields")), Some(id) => a.d.get_dictionary(id).ok().and_then(|d| a.list(d, "Kids")) };
        let found = list.and_then(|l| l.iter().find(|o| dict(a.at(o)).is_some_and(|d| text(a.get(d, "T")) == *g))).and_then(|o| o.as_reference().ok());
        up = Some(match found { Some(id) => id, None => { let id = a.d.add_object(obj([("T", say(g)), ("Kids", Object::Array(vec![]))])); push(a, up, Object::Reference(id)); id } });
    }
    push(a, up, field);
    Ok(())
}
fn push(a: &mut Agac, up: Option<ObjectId>, o: Object) {
    if let (Some(id), Ok(r)) = (up, o.as_reference()) { a.d.get_dictionary_mut(r).unwrap().set("Parent", Object::Reference(id)) }
    let key = if up.is_some() { "Kids" } else { "Fields" };
    let mut l = match up { None => a.dict(a.root(), "AcroForm").and_then(|x| a.list(x, key)), Some(id) => a.d.get_dictionary(id).ok().and_then(|d| a.list(d, key)) }.cloned().unwrap_or_default();
    l.push(o);
    match up { None => { if let Some(x) = a.inner_mut(&agac::yol(["AcroForm"])) { x.set(key, Object::Array(l)) } } Some(id) => a.d.get_dictionary_mut(id).unwrap().set(key, Object::Array(l)) }
}
/// Tek sayfalık görünüm belgesinin sayfasını form nesnesine çevirir.
fn form_of(a: &mut Agac, pdf: &[u8]) -> R<Object> {
    let Ok(d) = lopdf::Document::load_mem(pdf) else { return fail("Alanın görünümü hazırlanamadı.") };
    let s = Agac { d };
    let Some(&p) = s.pages().first() else { return fail("Alanın görünümü hazırlanamadı.") };
    let b = s.crop(p);
    let mut own = obj([("Type", n("XObject")), ("Subtype", n("Form")), ("BBox", nums(&[b.x, b.y, b.x + b.w, b.y + b.h]))]);
    if let r @ Object::Dictionary(_) = s.inherited(p, "Resources") { own.set("Resources", crate::fdf::copy(&s.d, &mut a.d, r, &mut HashMap::new())) }
    Ok(a.add(agac::packed(own, s.content(p))))
}
pub fn remove_field(m: &'static Api, bytes: &[u8], name: &str) -> R<Vec<u8>> {
    let mut a = Agac::load(m, bytes)?;
    let Some(id) = fields(&a).into_iter().find(|f| f.name == name).and_then(|f| f.id) else { return fail("Alan bulunamadı.") };
    let mut gone: Vec<ObjectId> = a.d.get_dictionary(id).ok().and_then(|d| a.list(d, "Kids")).map_or(vec![], |l| l.iter().filter_map(|o| o.as_reference().ok()).collect());
    gone.push(id);
    let mine = |o: &Object| o.as_reference().is_ok_and(|r| gone.contains(&r));
    for p in a.pages() { a.keep_annots(p, |_, o| !mine(o)) }
    // Boş kalan üst gruplar da silinir.
    let (mut last, mut up) = (id, a.d.get_dictionary(id).ok().and_then(|d| d.get(b"Parent").ok()?.as_reference().ok()));
    while let Some(g) = up {
        let Some(l) = a.d.get_dictionary(g).ok().and_then(|d| a.list(d, "Kids")).cloned() else { break };
        let left: Vec<Object> = l.into_iter().filter(|o| !o.as_reference().is_ok_and(|r| r == last)).collect();
        let empty = left.is_empty();
        let d = a.d.get_dictionary_mut(g).unwrap();
        d.set("Kids", Object::Array(left));
        up = d.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
        if !empty { last = (0, 0); break }
        last = g;
    }
    gone.push(last);
    let edit = |k: &str, a: &mut Agac| { let Some(l) = a.dict(a.root(), "AcroForm").and_then(|f| a.list(f, k)).cloned() else { return }; let l = l.into_iter().filter(|o| !o.as_reference().is_ok_and(|r| gone.contains(&r))).collect(); if let Some(f) = a.inner_mut(&agac::yol(["AcroForm"])) { f.set(k, Object::Array(l)) } };
    edit("CO", &mut a); edit("Fields", &mut a);
    a.finish(m)
}
