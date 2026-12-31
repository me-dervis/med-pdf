//! İmzadan sonra dosyaya eklenenler. Emin olunamayan her durum "başka değişiklik" sayılır.
use crate::agac::{decoded, dict, list, num, stream};
use crate::iptal::Kanit;
use crate::oku::{Dosya, Oku, kind, packed, space};
use crate::sertifika::{Hata, R, ic};
use crate::tel::Bytes;
use lopdf::{Dictionary, Object};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};

/// `None`: ekleme yok; `Validation`: yalnızca doğrulama verisi; `Signature`: yeni imza; `Other`: başka değişiklik ya da çözülemeyen ekleme.
#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Sonra { None, Validation, Signature, Other }

/// Belgeye eklenmiş uzun süreli doğrulama verisi (DSS).
pub fn dss(d: &Dosya) -> Kanit {
    let Some(s) = d.root().and_then(|r| dict(d.at(r.get(b"DSS").ok()?))) else { return Kanit::default() };
    let read = |k: &str| s.get(k.as_bytes()).ok().and_then(|o| list(d.at(o))).map_or(vec![], |a| a.iter().take(200).filter_map(|o| stream(d.at(o))).map(|s| Bytes(decoded(s))).filter(|b| !b.0.is_empty()).collect());
    Kanit { certs: read("Certs"), ocsps: read("OCSPs"), crls: read("CRLs") }
}
fn last_xref(b: &[u8]) -> Option<usize> {
    let from = b.len().saturating_sub(2048);
    let at = memchr::memmem::rfind(&b[from..], b"startxref")?;
    let mut o = Oku::at(b, from + at + 9);
    o.skip();
    o.digits().map(|v| v as usize)
}
#[derive(Clone, Copy)]
enum Yer { At(usize), In(u32, usize) }
/// `end` sonrasına eklenen bölümlerin, çapraz başvuru tablolarına göre değiştirdiği nesneler ve gösterdikleri kökler.
/// Yalnızca tabloda yazana bakılır; görüntüleyiciler de öyle yapar.
fn changes(pdf: &[u8], end: usize) -> Result<(BTreeMap<u32, Object>, Vec<Object>), &'static str> {
    let stop = last_xref(&pdf[..end]).ok_or("startxref yok")?;
    let (mut roots, mut seen, mut place) = (vec![], HashSet::new(), HashMap::<u32, Yer>::new());
    let mut pos = last_xref(pdf).ok_or("startxref yok")?;
    while pos != stop {
        if pos < end || pos >= pdf.len() || !seen.insert(pos) { return Err("Beklenmeyen tablo") }
        let mut o = Oku::at(pdf, pos);
        o.skip();
        let trailer = if o.word("xref") {
            loop {
                o.skip();
                if o.word("trailer") { break }
                let first = o.digits().ok_or("trailer yok")? as u32;
                o.skip();
                let count = o.digits().ok_or("Bozuk tablo")? as u32;
                for k in 0..count {
                    o.skip();
                    let (at, _, free) = (|| { let at = o.digits()?; o.skip(); let g = o.digits()?; o.skip(); let free = o.word("f"); if !free && !o.word("n") { return None } Some((at, g, free)) })().ok_or("Bozuk tablo")?;
                    let n = first.checked_add(k).ok_or("Bozuk tablo")?;
                    if !free { place.entry(n).or_insert(Yer::At(at as usize)); } else if n != 0 { return Err("Nesne silinmiş") }
                }
            }
            let Some(Object::Dictionary(t)) = o.object() else { return Err("trailer yok") };
            if t.has(b"XRefStm") { return Err("Karma tablo") }
            t
        } else {
            o.head().ok_or("Tablo yok")?;
            let Some(Object::Stream(s)) = o.object() else { return Err("Tablo yok") };
            let ints = |k: &str| s.dict.get(k.as_bytes()).ok().and_then(list).map(|a| a.iter().map(|x| num(x).unwrap_or(0.0) as usize).collect::<Vec<_>>());
            let w = ints("W").filter(|w| w.len() == 3 && w.iter().all(|x| *x < 9)).ok_or("Bozuk tablo")?;
            let size = s.dict.get(b"Size").ok().and_then(num).unwrap_or(0.0) as usize;
            let index = ints("Index").unwrap_or(vec![0, size]);
            let data = decoded(&s);
            let row = w.iter().sum::<usize>();
            if row == 0 { return Err("Bozuk tablo") }
            let mut rows = data.chunks_exact(row);
            for r in index.chunks_exact(2) { for k in 0..r[1] {
                let line = rows.next().ok_or("Eksik tablo")?;
                let read = |a: usize, n: usize| line[a..a + n].iter().fold(0usize, |v, x| v << 8 | *x as usize);
                let t = if w[0] > 0 { read(0, w[0]) } else { 1 };
                let (a, b, n) = (read(w[0], w[1]), read(w[0] + w[1], w[2]), (r[0] + k) as u32);
                match t { 1 => { place.entry(n).or_insert(Yer::At(a)); } 2 => { place.entry(n).or_insert(Yer::In(a as u32, b)); } _ => if n != 0 { return Err("Nesne silinmiş") } }
            } }
            s.dict
        };
        if trailer.has(b"Encrypt") { return Err("Şifreleme eklenmiş") }
        roots.push(trailer.get(b"Root").cloned().unwrap_or(Object::Null));
        pos = trailer.get(b"Prev").ok().and_then(num).ok_or("Önceki tablo yok")? as usize;
    }
    let direct = |n: u32| -> Result<Object, &'static str> {
        let Some(Yer::At(at)) = place.get(&n).copied().filter(|p| matches!(p, Yer::At(a) if *a >= end)) else { return Err("Nesne imzalı bölümü gösteriyor") };
        let mut o = Oku::at(pdf, at);
        if o.head().ok_or("Nesne yok")?.0 != n { return Err("Nesne numarası uyuşmuyor") }
        o.object().ok_or("Nesne okunamadı")
    };
    let mut objects = BTreeMap::new();
    for (&n, p) in &place {
        let o = match *p {
            Yer::At(_) => direct(n)?,
            Yer::In(s, i) => { let Object::Stream(s) = direct(s)? else { return Err("Nesne yok") }; packed(&s).and_then(|l| l.into_iter().nth(i)).filter(|x| x.0 == n).ok_or("Nesne numarası uyuşmuyor")?.1 }
        };
        objects.insert(n, o);
    }
    Ok((objects, roots))
}

pub fn same(a: Option<&Object>, b: Option<&Object>) -> bool {
    match (a, b) { (Some(Object::Stream(x)), Some(Object::Stream(y))) => x.dict == y.dict && x.content == y.content, _ => a == b }
}
fn id(o: Option<&Object>) -> Option<u32> { o.and_then(|o| o.as_reference().ok()).map(|r| r.0) }
fn key<'a>(d: &'a Dictionary, k: &str) -> Option<&'a Object> { d.get(k.as_bytes()).ok() }
fn below<'a>(o: &'a Object, skip: &str) -> Vec<&'a Object> {
    match o { Object::Array(a) => a.iter().collect(), Object::Dictionary(d) => d.iter().filter(|(k, _)| k.as_slice() != skip.as_bytes()).map(|x| x.1).collect(), Object::Stream(s) => s.dict.iter().map(|x| x.1).collect(), _ => vec![] }
}

/// İki sürüm: imzalanan (`old`) ve sonradan eklenenler (`new`).
/// `end`: imzalanan bölümün sonu; `fields`: formun son halinde sayılan alanlar.
struct Iki<'a> { old: &'a BTreeMap<u32, (u16, Object)>, new: &'a BTreeMap<u32, Object>, signed: std::cell::Cell<bool>, end: usize, fields: HashSet<u32> }
type Izin<'a> = &'a dyn Fn(Option<&Object>, Option<&Object>) -> bool;
impl<'a> Iki<'a> {
    fn was(&self, n: u32) -> Option<&'a Object> { self.old.get(&n).map(|o| &o.1) }
    fn get<'b>(&self, o: Option<&'b Object>, fresh: bool) -> Option<&'b Object> where 'a: 'b {
        let Some(Object::Reference((n, _))) = o else { return o };
        if fresh { self.new.get(n).or_else(|| self.was(*n)) } else { self.was(*n).or_else(|| self.new.get(n)) }
    }
    /// İmzalanan bölümden sonra atılmış bir imzanın değeri mi? Eski bir imzayı ya da boş bir kaydı gösteren kutu, üstüne çizilen görüntüyü imza gibi gizlerdi.
    fn fresh_value(&self, v: Option<&Object>) -> bool {
        let Some(v) = self.get(v, true).and_then(dict) else { return false };
        let range: Vec<f64> = self.get(key(v, "ByteRange"), true).and_then(list).map_or(vec![], |a| a.iter().map(|x| num(x).unwrap_or(-1.0)).collect());
        matches!(range[..], [a, b, _, _] if a == 0.0 && b >= self.end as f64) && matches!(self.get(key(v, "Contents"), true), Some(Object::String(s, _)) if !s.is_empty())
    }
    /// Listelenen, yani kullanıcıya ayrıca gösterilen yeni bir imza mı? Sağlam olup olmadığı kendi satırında yazar.
    fn added_signature(&self, o: &Object) -> bool {
        let Some(w) = id(Some(o)).filter(|n| !self.old.contains_key(n) && self.fields.contains(n)).and_then(|n| dict(self.new.get(&n)?)) else { return false };
        let is = |k: &str, v: &str| key(w, k) == Some(&Object::Name(v.into()));
        if !is("FT", "Sig") || !is("Subtype", "Widget") || w.has(b"Kids") || !self.fresh_value(key(w, "V")) { return false }
        let Some(v) = self.get(key(w, "V"), true).and_then(dict) else { return false };
        let r: Vec<f64> = self.get(key(w, "Rect"), true).and_then(list).map_or(vec![], |a| a.iter().map(|x| num(x).unwrap_or(f64::NAN)).collect());
        let hidden = matches!(r[..], [a, b, c, d] if a == c && b == d);
        if !hidden || key(v, "SubFilter") != Some(&Object::Name(b"ETSI.RFC3161".to_vec())) { self.signed.set(true) }
        true
    }
    /// Dizi, yalnızca sonuna eklenen imzalarla büyümüş olmalı.
    fn grown(&self, a: Option<&Object>, b: Option<&Object>) -> bool {
        let (x, y) = (self.get(a, false), self.get(b, true).and_then(list));
        let Some(after) = y else { return false };
        let before: &[Object] = match x { None => &[], Some(o) => match list(o) { Some(l) => l, None => return false } };
        after.len() >= before.len() && before.iter().zip(after).all(|(p, q)| same(Some(p), Some(q))) && after[before.len()..].iter().all(|o| self.added_signature(o))
    }
    /// `special` dışındaki bütün anahtarlar aynı kalmalı.
    fn only(&self, a: &Dictionary, b: Option<&Object>, special: &[(&str, Izin)]) -> bool {
        let Some(b) = b.and_then(dict) else { return false };
        a.iter().chain(b.iter().filter(|(k, _)| !a.has(k))).all(|(k, _)| {
            let (x, y) = (a.get(k).ok(), b.get(k).ok());
            same(x, y) || special.iter().any(|(s, f)| s.as_bytes() == k.as_slice() && f(x, y))
        })
    }
    fn form(&self, a: Option<&Object>, b: Option<&Object>) -> bool {
        let y = self.get(b, true);
        match self.get(a, false).and_then(dict) {
            Some(x) => self.only(x, y, &[("Fields", &|a, b| self.grown(a, b)), ("SigFlags", &|_, _| true)]),
            None => y.and_then(dict).is_some_and(|y| y.iter().all(|(k, _)| [&b"Fields"[..], b"SigFlags", b"DR", b"DA"].contains(&k.as_slice())) && self.grown(None, key(y, "Fields")))
        }
    }
}
/// İmzadan sonra eklenenlerin belgeyi görünür biçimde değiştirip değiştirmediğini sınıflandırır.
pub fn later(pdf: &[u8], end: usize, whole: &Dosya) -> Sonra {
    if pdf[end..].iter().all(|c| space(*c)) { return Sonra::None }
    classify(pdf, end, whole).unwrap_or_else(|e| { eprintln!("İmza sonrası ekleme çözülemedi: {e}"); Sonra::Other })
}
fn classify(pdf: &[u8], end: usize, whole: &Dosya) -> Result<Sonra, &'static str> {
    let old = Dosya::scan(&pdf[..end]).ok_or("Belge yapısı okunamadı")?;
    let (objects, roots) = changes(pdf, end)?;
    let root = old.trailer.get(b"Root").map_err(|_| "Kök yok")?;
    if roots.iter().any(|r| r != root) { return Ok(Sonra::Other) }
    let root = id(Some(root)).ok_or("Kök yok")?;
    // Dosyayı baştan sona tarayan bir okuyucu da tablodakiyle aynı içeriği görmeli.
    for (n, (_, o)) in &old.objects { if !same(whole.get(*n), Some(objects.get(n).unwrap_or(o))) { return Ok(Sonra::Other) } }
    for (n, o) in &objects { if !same(whole.get(*n), Some(o)) && !matches!(kind(o), b"XRef" | b"ObjStm") { return Ok(Sonra::Other) } }

    let catalog = old.root().ok_or("Kök yok")?;
    let metadata = id(key(catalog, "Metadata"));
    // Doğrulama verisine ve belge bilgisine ait nesneler; başka yerde de kullanılıyorlarsa bu ayrıcalık verilmez.
    let mut aside: HashSet<u32> = metadata.into_iter().chain(id(key(&old.trailer, "Info"))).collect();
    let mut stack: Vec<&Object> = key(catalog, "DSS").into_iter().collect();
    while let Some(o) = stack.pop() { match o { Object::Reference((n, _)) => if aside.insert(*n) { stack.extend(old.get(*n)) }, _ => stack.extend(below(o, "")) } }
    let mut used = HashSet::new();
    let mut visit = |o: &Object, skip: &str| { let mut stack = below(o, skip); while let Some(o) = stack.pop() { match o { Object::Reference((n, _)) => { used.insert(*n); } _ => stack.extend(below(o, "")) } } };
    for (n, (_, o)) in &old.objects { if *n == root { visit(o, "DSS") } else if !aside.contains(n) { visit(o, "") } }
    let is_aside = |n: u32| aside.contains(&n) && (Some(n) == metadata || !used.contains(&n));

    let mut two = Iki { old: &old.objects, new: &objects, signed: false.into(), end, fields: HashSet::new() };
    two.fields = objects.get(&root).and_then(dict).or(Some(catalog)).and_then(|c| two.get(key(c, "AcroForm"), true)).and_then(dict).and_then(|f| two.get(key(f, "Fields"), true)).and_then(list).map_or(HashSet::new(), |a| a.iter().filter_map(|o| id(Some(o))).collect());
    let two = two;
    let grown = |a: Option<&Object>, b: Option<&Object>| two.grown(a, b);
    let yes = |_: Option<&Object>, _: Option<&Object>| true;
    let form_id = id(key(catalog, "AcroForm"));
    let mut lists: HashSet<u32> = two.get(key(catalog, "AcroForm"), false).and_then(dict).and_then(|f| id(key(f, "Fields"))).into_iter().collect();
    let pages: HashSet<u32> = {
        let (mut out, mut seen, mut stack) = (HashSet::new(), HashSet::new(), id(key(catalog, "Pages")).into_iter().collect::<Vec<_>>());
        while let Some(n) = stack.pop() {
            if !seen.insert(n) { continue }
            let Some(d) = old.get(n).and_then(dict) else { continue };
            match key(d, "Kids").map(|k| old.at(k)).and_then(list) { Some(k) => stack.extend(k.iter().filter_map(|o| id(Some(o)))), None => { lists.extend(id(key(d, "Annots"))); out.insert(n); } }
        }
        out
    };
    for (n, o) in &objects {
        let Some(was) = old.get(*n) else { if used.contains(n) { return Ok(Sonra::Other) } continue };
        if same(Some(was), Some(o)) { continue }
        let (a, b) = (Some(was), Some(o));
        let ok = if *n == root { two.only(catalog, b, &[("DSS", &yes), ("Extensions", &yes), ("AcroForm", &|a, b| two.form(a, b)), ("Metadata", &|a, _| a.is_none())]) }
            else if is_aside(*n) { true }
            else if Some(*n) == form_id { two.form(a, b) }
            else if lists.contains(n) { grown(a, b) }
            else if pages.contains(n) { dict(was).is_some_and(|w| two.only(w, b, &[("Annots", &grown)])) }
            else if let Some(w) = dict(was).filter(|w| key(w, "FT") == Some(&Object::Name(b"Sig".to_vec())) && !w.has(b"V")) {
                two.signed.set(true);
                two.fields.contains(n) && dict(o).is_some_and(|d| two.fresh_value(key(d, "V"))) && two.only(w, b, &[("V", &yes), ("AP", &yes), ("M", &yes), ("F", &yes)])
            } else { false };
        if !ok { return Ok(Sonra::Other) }
    }
    Ok(if two.signed.get() { Sonra::Signature } else { Sonra::Validation })
}
pub fn scan(pdf: &[u8]) -> R<Dosya> { Dosya::scan(pdf).ok_or_else(|| -> Hata { ic("Belge yapısı okunamadı") }) }
