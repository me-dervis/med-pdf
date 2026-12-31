//! Form alanları: okuma, doldurma, hesaplama.
use crate::belge::{Belge, R, Rect, fail, utf16};
use crate::hesap::{self, Calc};
use crate::not::WIDGET;
use crate::pdfium::H;
use crate::tel::{Fill, Value};
use crate::yaz::{self, Color, FieldStyle};
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::ffi::{CString, c_int, c_ulong};
use std::ptr::{null, null_mut};
use std::rc::Rc;
use std::sync::Arc;

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Text, Checkbox, Radio, Combo, List }
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub index: i32, pub kind: Kind, pub rect: Rect, pub name: String, pub label: String, pub value: String, pub checked: bool, pub options: Vec<String>, pub read_only: bool, pub required: bool, pub multiline: bool, pub password: bool,
    /// Açılır listeye listede olmayan bir değer de yazılabilir.
    pub editable: bool, pub max_length: Option<usize>,
    /// Belge bu alanı, MED-PDF'in tanımadığı bir betikle hesaplıyor.
    pub calculated: bool
}
const FORMAT: c_int = 13;
const CALCULATE: c_int = 15;
fn script(d: &Belge, a: H, event: c_int) -> String { d.read16(|b, n| unsafe { (d.m.FPDFAnnot_GetFormAdditionalActionJavaScript)(d.form, a, event, b, n) }) }
fn name(d: &Belge, a: H) -> String { d.read16(|b, n| unsafe { (d.m.FPDFAnnot_GetFormFieldName)(d.form, a, b, n) }) }
fn export(d: &Belge, a: H) -> String { d.read16(|b, n| unsafe { (d.m.FPDFAnnot_GetFormFieldExportValue)(d.form, a, b, n) }) }

pub fn field(d: &Belge, a: H, index: i32, rect: Rect) -> Option<Field> {
    let m = d.m;
    if d.form.is_null() { return None }
    unsafe {
        let kind = match (m.FPDFAnnot_GetFormFieldType)(d.form, a) { 2 => Kind::Checkbox, 3 => Kind::Radio, 4 => Kind::Combo, 5 => Kind::List, 6 => Kind::Text, _ => return None };
        let flags = (m.FPDFAnnot_GetFormFieldFlags)(d.form, a);
        let options = if matches!(kind, Kind::Combo | Kind::List) { (0..(m.FPDFAnnot_GetOptionCount)(d.form, a)).map(|i| d.read16(|b, n| (m.FPDFAnnot_GetOptionLabel)(d.form, a, i, b, n))).collect() } else { vec![] };
        let mut max = 0f32;
        if kind != Kind::Text || (m.FPDFAnnot_GetNumberValue)(a, c"MaxLen".as_ptr(), &mut max) == 0 { max = 0.0 }
        let own = name(d, a);
        let label = d.read16(|b, n| (m.FPDFAnnot_GetFormFieldAlternateName)(d.form, a, b, n));
        let js = script(d, a, CALCULATE);
        Some(Field {
            index, kind, rect, options, label: if !label.is_empty() { label } else if !own.is_empty() { own.clone() } else { "Form alanı".into() }, name: own,
            value: d.read16(|b, n| (m.FPDFAnnot_GetFormFieldValue)(d.form, a, b, n)).replace("\r\n", "\n").replace('\r', "\n"),
            checked: matches!(kind, Kind::Checkbox | Kind::Radio) && (m.FPDFAnnot_IsChecked)(d.form, a) != 0,
            read_only: flags & 1 != 0, required: flags & 2 != 0, multiline: kind == Kind::Text && flags & 1 << 12 != 0, password: kind == Kind::Text && flags & 1 << 13 != 0,
            editable: kind == Kind::Combo && flags & 1 << 18 != 0, max_length: (max > 0.0).then_some(max as usize), calculated: !js.is_empty() && hesap::parse_calc(&js).is_none()
        })
    }
}

/// PDFium'un vermediği alan bilgileri: ada göre en çok karakter sayısı ve hizalama, nesne numarasına göre alanın kendi dönüşü.
#[derive(Default)]
pub struct Details { pub limits: HashMap<String, usize>, pub aligns: HashMap<String, i32>, pub turns: HashMap<u32, i32> }
/// Daha büyük dosyalarda ikinci bir okuma kullanıcıyı bekletir; o zaman bu bilgiler olmadan devam edilir.
const MAX_BYTES: usize = 60_000_000;
pub fn details(d: &Belge) -> Rc<Details> { d.details.get_or_init(|| Rc::new(read_details(d).unwrap_or_default())).clone() }
/// Şifreli belge, ikinci bir kopyada koruması kaldırılarak okunur; açık belgeye dokunulmaz.
pub fn plain(d: &Belge) -> R<Vec<u8>> {
    let bytes = d.save(false)?;
    if !d.encrypted() { return Ok(bytes) }
    Belge::open(d.m, Arc::new(bytes), d.password())?.protect("", "", 0)
}
fn read_details(d: &Belge) -> Option<Details> {
    let bytes = plain(d).ok()?;
    if bytes.len() > MAX_BYTES { return None }
    let doc = Document::load_mem(&bytes).ok()?;
    let form = resolve(&doc, doc.catalog().ok()?.get(b"AcroForm").ok()?)?.as_dict().ok()?;
    let mut out = Details::default();
    let q = form.get(b"Q").ok().and_then(|o| resolve(&doc, o)).and_then(|o| o.as_i64().ok());
    let mut seen = HashSet::new();
    for f in resolve(&doc, form.get(b"Fields").ok()?)?.as_array().ok()? { if let Ok(id) = f.as_reference() { walk(&doc, id, "", None, q, &mut out, &mut seen) } }
    Some(out)
}
fn resolve<'a>(doc: &'a Document, o: &'a Object) -> Option<&'a Object> { doc.dereference(o).ok().map(|x| x.1) }
fn walk(doc: &Document, id: ObjectId, above: &str, max: Option<i64>, align: Option<i64>, out: &mut Details, seen: &mut HashSet<ObjectId>) {
    if !seen.insert(id) { return }
    let Some(f) = doc.get_dictionary(id).ok() else { return };
    let get = |f: &Dictionary, k: &[u8]| f.get(k).ok().and_then(|o| resolve(doc, o)).cloned();
    let part = get(f, b"T").and_then(|t| lopdf::decode_text_string(&t).ok());
    let own = match &part { Some(p) if above.is_empty() => p.clone(), Some(p) => format!("{above}.{p}"), None => above.to_string() };
    let max = get(f, b"MaxLen").and_then(|o| o.as_i64().ok()).or(max);
    let align = get(f, b"Q").and_then(|o| o.as_i64().ok()).or(align);
    if let Some(r) = get(f, b"MK").and_then(|o| o.as_dict().ok().cloned()).and_then(|mk| get(&mk, b"R")).and_then(|r| r.as_i64().ok()) && r % 360 != 0 { out.turns.insert(id.0, r.rem_euclid(360) as i32); }
    if let Some(m) = max.filter(|m| *m > 0) { out.limits.insert(own.clone(), m as usize); }
    if let Some(a) = align.filter(|a| *a != 0) { out.aligns.insert(own.clone(), a as i32); }
    for k in get(f, b"Kids").and_then(|k| k.as_array().ok().cloned()).unwrap_or_default() { if let Ok(id) = k.as_reference() { walk(doc, id, &own, max, align, out, seen) } }
}

/// Alanın nesne numarası, türü ve bu kutunun işaretli durumunun adı.
fn control(d: &Belge, a: H) -> Option<(u32, i32, CString)> {
    let m = d.m;
    unsafe {
        let id = (m.EPDFAnnot_GetObjectNumber)(a);
        let model = if id > 0 { (m.EPDFForm_LoadModel)(d.doc) } else { null_mut() };
        if model.is_null() { return None }
        let mut found = None;
        'all: for f in 0..(m.EPDFForm_CountFields)(model) {
            for w in 0..(m.EPDFForm_CountFieldWidgets)(model, f) {
                if (m.EPDFForm_GetFieldWidgetObjNum)(model, f, w) != id { continue }
                let n = (m.EPDFForm_GetFieldWidgetOnState)(model, f, w, null_mut(), 0);
                let mut on = vec![0u8; n as usize];
                if n > 1 { (m.EPDFForm_GetFieldWidgetOnState)(model, f, w, on.as_mut_ptr(), n); }
                on.pop();
                found = Some(((m.EPDFForm_GetFieldObjNum)(model, f), (m.EPDFForm_GetFieldFamily)(model, f), CString::new(on).unwrap_or_default()));
                break 'all;
            }
        }
        (m.EPDFForm_CloseModel)(model);
        found.filter(|f| f.0 != 0)
    }
}
/// Alanın değerini yazar. Onay kutularında boş `text` işareti kaldırır, başka her değer bu kutuyu işaretler.
fn put(d: &Belge, a: H, text: Option<&str>) -> bool {
    let m = d.m;
    unsafe {
        let Some((id, family, on)) = control(d, a) else { return false };
        let mut changed: c_ulong = 0;
        let wide = utf16(text.unwrap_or(""));
        let p = wide.as_ptr();
        0 != match family {
            2 | 3 => (m.EPDFForm_SetToggle)(d.doc, id, if text.is_some() { on.as_ptr() } else { null() }, null_mut(), 0, &mut changed),
            4 => (m.EPDFForm_SetTextValue)(d.doc, id, p, null_mut(), 0, &mut changed),
            5 | 6 => (m.EPDFForm_SetChoiceValues)(d.doc, id, &p, !text.unwrap_or("").is_empty() as c_ulong, null_mut(), 0, &mut changed),
            _ => 0
        }
    }
}
fn style(d: &Belge, a: H, f: &Field) -> FieldStyle {
    let m = d.m;
    let color = |call: &dyn Fn(*mut u32, *mut u32, *mut u32) -> c_int| -> Option<Color> { let mut c = [0; 3]; let [r, g, b] = &mut c; (call(r, g, b) != 0).then_some(c) };
    let (mut size, mut width) = (0f32, 1f32);
    unsafe {
        if (m.FPDFAnnot_GetFontSize)(d.form, a, &mut size) == 0 { size = 0.0 }
        (m.EPDFAnnot_GetBorderStyle)(a, &mut width);
        FieldStyle {
            color: color(&|r, g, b| (m.FPDFAnnot_GetFontColor)(d.form, a, r, g, b)).unwrap_or_default(), size: size as f64, align: (m.EPDFAnnot_GetTextAlignment)(a),
            border: color(&|r, g, b| (m.EPDFAnnot_GetMKColor)(a, 0, r, g, b)), background: color(&|r, g, b| (m.EPDFAnnot_GetMKColor)(a, 1, r, g, b)), border_width: width as f64, multiline: f.multiline, password: f.password,
            comb: if f.kind == Kind::Text && (m.FPDFAnnot_GetFormFieldFlags)(d.form, a) & 1 << 24 != 0 { f.max_length.unwrap_or(0) } else { 0 }, options: (f.kind == Kind::List).then(|| f.options.clone())
        }
    }
}
/// `own`: değeri MED-PDF hesapladı; salt okunur alana da yazılır.
pub fn set(d: &Belge, page: usize, index: i32, value: &Value, own: bool) -> R<()> {
    let m = d.m;
    d.valid(&[page])?;
    let Some(f) = d.marks(page)?.fields.into_iter().find(|x| x.index == index) else { return fail("Form alanı bulunamadı.") };
    if f.read_only && !own { return fail("Bu alan salt okunur.") }
    if matches!(f.kind, Kind::Checkbox | Kind::Radio) {
        let on = match value { Value::Mark(b) => *b, Value::Text(t) => !t.is_empty(), Value::List(_) => true };
        return d.with_page(page, |p| d.with_annot(p, index, |a| {
            let state = export(d, a);
            if !put(d, a, on.then_some(&state).filter(|s| *s != "Off").map(|s| s.as_str())) || (unsafe { (m.FPDFAnnot_IsChecked)(d.form, a) } != 0) != on { return fail("Alan işaretlenemedi.") }
            Ok(())
        }))
    }
    let text = match value { Value::Text(t) => t.clone(), Value::Mark(b) => b.to_string(), Value::List(l) => l.join(",") };
    if let Some(max) = f.max_length && text.chars().count() > max { return fail(format!("Bu alana en çok {max} karakter yazılabilir.")) }
    if (f.kind == Kind::List || f.kind == Kind::Combo && !f.editable) && !text.is_empty() && !f.options.contains(&text) { return fail("Bu seçenek listede yok.") }
    let (id, copies, format) = d.with_page(page, |p| d.with_annot(p, index, |a| Ok((name(d, a), unsafe { (m.FPDFAnnot_GetFormControlCount)(d.form, a) }, script(d, a, FORMAT)))))?;
    let shown = if f.kind == Kind::Text && text.bytes().any(|c| c.is_ascii_digit()) { hesap::format_number(hesap::to_number(&text), &format) } else { None }.unwrap_or_else(|| text.clone());
    // Aynı alan başka sayfalarda da görünüyorsa hepsi birlikte yenilenir.
    let more = details(d);
    let mut places = vec![];
    for p in if copies > 1 { 0..d.page_count() } else { page..page + 1 } {
        d.with_page(p, |h| {
            for i in 0..unsafe { (m.FPDFPage_GetAnnotCount)(h) } {
                d.with_annot(h, i, |a| {
                    if unsafe { (m.FPDFAnnot_GetSubtype)(a) } != WIDGET || name(d, a) != id { return Ok(()) }
                    let r = d.get_rect(a);
                    let mut s = style(d, a, &f);
                    if s.align == 0 { s.align = more.aligns.get(&id).copied().unwrap_or(0) }
                    let turn = more.turns.get(&unsafe { (m.EPDFAnnot_GetObjectNumber)(a) }).copied().unwrap_or(0);
                    places.push((p, i, yaz::field_look(&shown, r.w, r.h, turn, &s)?));
                    Ok(())
                })?;
            }
            Ok(())
        })?;
    }
    d.with_page(page, |p| d.with_annot(p, index, |a| if put(d, a, Some(&text)) { Ok(()) } else { fail("Alana yazılamadı.") }))?;
    for (p, i, pdf) in places { d.with_page(p, |h| d.with_annot(h, i, |a| d.set_look(a, pdf)))? }
    Ok(())
}
/// Alanları adına göre doldurur; değeri gerçekten yazılan alanların sayısını verir.
pub fn fill(d: &Belge, values: &[Fill]) -> R<usize> {
    let want: HashMap<&str, String> = values.iter().map(|v| (v.name.as_str(), match &v.value { Value::List(l) => l.first().cloned().unwrap_or_default(), Value::Text(t) => t.clone(), Value::Mark(b) => b.to_string() })).collect();
    let (mut done, mut texts, mut shown) = (HashSet::new(), HashSet::new(), HashSet::new());
    // Düğmenin değeri önce okunur adıyla aranır; hiçbirinde yoksa dosyadaki değer PDF'in iç adı ("1" gibi) sayılır.
    for p in 0..d.page_count() { for f in d.marks(p)?.fields { if f.kind == Kind::Radio && let Some(t) = want.get(f.name.as_str()) && d.with_page(p, |h| d.with_annot(h, f.index, |a| Ok(export(d, a) == *t)))? { shown.insert(f.name); } } }
    for p in 0..d.page_count() {
        for f in d.marks(p)?.fields {
            let Some(text) = want.get(f.name.as_str()).filter(|_| !f.read_only).cloned() else { continue };
            let value = if matches!(f.kind, Kind::Checkbox | Kind::Radio) {
                let (on, inner) = d.with_page(p, |h| d.with_annot(h, f.index, |a| Ok((export(d, a), control(d, a).map_or(String::new(), |c| c.2.to_string_lossy().into_owned())))))?;
                let mark = text == on || !text.is_empty() && !shown.contains(&f.name) && text == inner || f.kind == Kind::Checkbox && ["evet", "yes", "true", "on", "1", "x"].contains(&text.to_lowercase().as_str());
                if f.kind == Kind::Radio && !mark && (shown.contains(&f.name) || !["", "Off"].contains(&&*text)) { continue }
                if mark == f.checked { done.insert(f.name); continue }
                Value::Mark(mark)
            } else if !texts.insert(f.name.clone()) { continue } else { Value::Text(text) };
            if set(d, p, f.index, &value, false).is_ok() { done.insert(f.name); }
        }
    }
    if done.is_empty() { return fail("Dosyadaki adlar bu belgedeki alanlarla eşleşmiyor.") }
    Ok(done.len())
}
pub struct Known { page: usize, name: String, calc: Calc }
/// Tanınan hesapları yeniler. Birbirine bağlı alanlar için değer değişmeyene kadar yinelenir.
pub fn recalculate(d: &Belge) -> R<()> {
    if d.form.is_null() { return Ok(()) }
    let count = d.page_count();
    let old = d.calcs.borrow().as_ref().filter(|k| k.0 == count).map(|k| k.1.clone());
    let known = match old { Some(k) => k, None => {
        let mut list: Vec<Known> = vec![];
        for page in 0..count {
            d.with_page(page, |p| {
                for i in 0..unsafe { (d.m.FPDFPage_GetAnnotCount)(p) } {
                    d.with_annot(p, i, |a| {
                        if unsafe { (d.m.FPDFAnnot_GetSubtype)(a) } != WIDGET { return Ok(()) }
                        if let Some(calc) = hesap::parse_calc(&script(d, a, CALCULATE)) { let name = name(d, a); if !list.iter().any(|x| x.name == name) { list.push(Known { page, name, calc }) } }
                        Ok(())
                    })?;
                }
                Ok(())
            })?;
        }
        let k = Rc::new(list);
        *d.calcs.borrow_mut() = Some((count, k.clone()));
        k
    } };
    if known.is_empty() { return Ok(()) }
    let mut values: HashMap<String, String> = HashMap::new();
    for p in 0..count { for f in d.raw_marks(p)?.fields { if !matches!(f.kind, Kind::Checkbox | Kind::Radio) || f.checked { values.insert(f.name, f.value); } } }
    let mut changed = HashSet::new();
    for _ in 0..12 {
        let mut moved = false;
        for c in known.iter() {
            let now = c.calc.run(&|n| values.get(n).cloned().unwrap_or_default());
            if values.get(&c.name).is_some_and(|v| !v.is_empty() && (hesap::to_number(v) == now || *v == now.to_string())) { continue }
            values.insert(c.name.clone(), now.to_string());
            changed.insert(&c.name);
            moved = true;
        }
        if !moved { break }
    }
    for c in known.iter().filter(|c| changed.contains(&c.name)) {
        if let Some(f) = d.raw_marks(c.page)?.fields.into_iter().find(|x| x.name == c.name) { set(d, c.page, f.index, &Value::Text(values[&c.name].clone()), true)? }
    }
    Ok(())
}
