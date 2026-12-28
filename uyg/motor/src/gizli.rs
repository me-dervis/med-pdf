//! Belgenin sayfada görünmeyen içerikleri: ses ve video, JavaScript, XFA verisi, adlandırılmış hedefler.
use crate::agac::{self, Agac, decoded, dict, list, n, num, say, stream};
use crate::belge::{R, fail};
use crate::duzen::len16;
use crate::ek::{Line, Report};
use crate::pdfium::Api;
use crate::tel::Bytes;
use lopdf::{Dictionary, Object, Stream};
use serde::Serialize;
use std::collections::HashSet;

fn decode_text(b: &[u8]) -> String { if b.starts_with(&[0xfe, 0xff]) { String::from_utf16_lossy(&b[2..].chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()) } else { String::from_utf8_lossy(b.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(b)).into_owned() } }
fn text(o: &Object) -> String { match o { Object::Stream(s) => decode_text(&decoded(s)), o => agac::text(o) } }

#[derive(Serialize)]
pub struct Media { page: usize, name: String, r#type: String, size: usize, #[serde(skip_serializing_if = "Option::is_none")] data: Option<Bytes> }
fn mime(ext: &str) -> &'static str { match ext { "mp4" | "m4v" => "video/mp4", "mov" => "video/quicktime", "webm" => "video/webm", "ogv" => "video/ogg", "mp3" => "audio/mpeg", "m4a" => "audio/mp4", "aac" => "audio/aac", "wav" => "audio/wav", "ogg" | "oga" => "audio/ogg", "flac" => "audio/flac", "avi" => "video/x-msvideo", "wmv" => "video/x-ms-wmv", "flv" => "video/x-flv", "mpg" | "mpeg" => "video/mpeg", "swf" => "application/x-shockwave-flash", "u3d" => "model/u3d", "prc" => "model/prc", _ => "application/octet-stream" } }
fn sound(a: &Agac, s: &Stream) -> Vec<u8> {
    let num = |k: &str, d: u32| a.num(&s.dict, k).map_or(d, |v| v as u32);
    let (rate, channels, bits) = (num("R", 8000), num("C", 1), num("B", 8));
    let kind = a.name(&s.dict, "E");
    let mut raw = decoded(s);
    let code: u16 = match kind.as_str() { "muLaw" => 7, "ALaw" => 6, _ => 1 };
    // PDF büyük uçlu yazar, WAV küçük uçlu ister; 8 bitte işaretli örnekler kaydırılır.
    if code == 1 && bits == 16 { raw.truncate(raw.len() / 2 * 2); for c in raw.chunks_exact_mut(2) { c.swap(0, 1) } }
    if code == 1 && bits == 8 && kind == "Signed" { for b in &mut raw { *b ^= 0x80 } }
    let mut h = b"RIFF".to_vec();
    h.extend((36 + raw.len() as u32).to_le_bytes()); h.extend(b"WAVEfmt "); h.extend(16u32.to_le_bytes()); h.extend(code.to_le_bytes()); h.extend((channels as u16).to_le_bytes());
    h.extend(rate.to_le_bytes()); h.extend((rate * channels * bits / 8).to_le_bytes()); h.extend(((channels * bits / 8) as u16).to_le_bytes()); h.extend((bits as u16).to_le_bytes()); h.extend(b"data"); h.extend((raw.len() as u32).to_le_bytes()); h.extend(raw);
    h
}
struct Toplanan { out: Vec<Media>, seen: HashSet<*const Object>, take: i64 }
impl Toplanan {
    fn add(&mut self, page: usize, name: String, kind: &str, b: Vec<u8>) { let mine = self.out.len() as i64 == self.take; self.out.push(Media { page, name, r#type: kind.into(), size: b.len(), data: mine.then_some(Bytes(b)) }) }
    fn walk(&mut self, a: &Agac, v: &Object, page: usize, deep: usize) {
        if deep > 14 || self.seen.contains(&(v as *const _)) { return }
        let d = match v { Object::Array(l) => { for x in l { self.walk(a, a.at(x), page, deep + 1) } return } Object::Dictionary(d) => d, Object::Stream(s) => &s.dict, _ => return };
        self.seen.insert(v);
        self.inside(a, d, page, deep);
    }
    fn inside(&mut self, a: &Agac, d: &Dictionary, page: usize, deep: usize) {
        if let Some(ef) = a.dict(d, "EF") {
            let o = Some(a.get(ef, "UF")).filter(|o| !o.is_null()).unwrap_or(a.get(ef, "F"));
            if let Some(s) = stream(o) && self.seen.insert(o) {
                let name = [a.text(d, "UF"), a.text(d, "F"), format!("icerik-{}", self.out.len() + 1)].into_iter().find(|s| !s.is_empty()).unwrap();
                let name = name.rsplit(['/', '\\']).next().unwrap().to_string();
                let kind = mime(&name.rsplit('.').next().unwrap().to_lowercase());
                self.add(page, name, kind, decoded(s));
            }
            return
        }
        for (k, x) in d.iter() {
            let key = String::from_utf8_lossy(k);
            if ["P", "Parent", "AP", "Popup", "AN", "IRT"].contains(&&*key) { continue }
            let v = a.at(x);
            match (&*key, stream(v)) {
                ("Sound", Some(s)) => if self.seen.insert(v) { let name = format!("ses-{}.wav", self.out.len() + 1); self.add(page, name, "audio/wav", sound(a, s)) },
                ("3DD", Some(s)) => if self.seen.insert(v) { let t = Some(a.name(&s.dict, "Subtype").to_lowercase()).filter(|t| !t.is_empty()).unwrap_or("u3d".into()); let name = format!("model-{}.{t}", self.out.len() + 1); self.add(page, name, mime(&t), decoded(s)) },
                _ => self.walk(a, v, page, deep + 1)
            }
        }
    }
}
/// `take` verilirse yalnızca o sıradaki ögenin baytları da döner.
pub fn media(m: &'static Api, bytes: &[u8], take: i64) -> R<Vec<Media>> {
    let a = Agac::load(m, bytes)?;
    let mut t = Toplanan { out: vec![], seen: HashSet::new(), take };
    for (page, p) in a.pages().into_iter().enumerate() { for o in a.list(a.page(p), "Annots").into_iter().flatten() {
        let v = a.at(o);
        if dict(v).is_some_and(|d| ["Movie", "Sound", "Screen", "RichMedia", "3D"].contains(&a.name(d, "Subtype").as_str())) { t.walk(&a, v, page, 0) }
    } }
    Ok(t.out)
}

fn event(k: &str) -> &str { match k { "K" => "tuşa basınca", "F" => "biçimlendirme", "V" => "doğrulama", "C" => "hesap", "E" => "fare girince", "X" => "fare çıkınca", "D" => "basınca", "U" => "bırakınca", "Fo" => "odaklanınca", "Bl" => "odaktan çıkınca", "O" => "açılınca", "WC" => "kapanırken", "WS" => "kaydederken", "DS" => "kaydedince", "WP" => "yazdırırken", "DP" => "yazdırınca", "A" => "tıklayınca", k => k } }
struct Betik { place: String, page: Option<usize>, code: String }
struct Betikler<'a> { a: &'a Agac, found: Vec<Betik>, seen: HashSet<*const Dictionary> }
impl<'a> Betikler<'a> {
    fn take(&mut self, d: Option<&'a Dictionary>, place: &str, page: Option<usize>, deep: usize) {
        let Some(d) = d.filter(|d| deep < 200 && !self.seen.contains(&(*d as *const _))) else { return };
        if self.a.name(d, "S") == "JavaScript" { self.seen.insert(d); self.found.push(Betik { place: place.into(), page, code: text(self.a.get(d, "JS")) }) }
        match self.a.get(d, "Next") { Object::Array(l) => for x in l { self.take(dict(self.a.at(x)), place, page, deep + 1) }, o => self.take(dict(o), place, page, deep + 1) }
    }
    fn events(&mut self, d: Option<&'a Dictionary>, place: &str, page: Option<usize>) { for (k, v) in d.and_then(|d| self.a.dict(d, "AA")).into_iter().flat_map(|d| d.iter()) { self.take(dict(self.a.at(v)), &format!("{place}, {}", event(&String::from_utf8_lossy(k))), page, 0) } }
}
pub fn scripts(m: &'static Api, bytes: &[u8]) -> R<Report> {
    let a = Agac::load(m, bytes)?;
    let mut b = Betikler { a: &a, found: vec![], seen: HashSet::new() };
    for (name, v) in tree(&a, "JavaScript") { b.take(dict(v), &format!("Belge açılırken: {name}"), None, 0) }
    b.take(a.dict(a.root(), "OpenAction"), "Belge açılınca", None, 0);
    b.events(Some(a.root()), "Belge", None);
    for (i, p) in a.pages().into_iter().enumerate() {
        b.events(Some(a.page(p)), "Sayfa", Some(i));
        for (_, x) in a.annots(p) {
            let up = a.dict(x, "Parent");
            let name = [text(a.get(x, "T")), up.map_or(String::new(), |u| text(a.get(u, "T")))].into_iter().find(|s| !s.is_empty());
            let place = name.map_or("Bağlantı ya da not".into(), |n| format!("“{n}” alanı"));
            b.take(a.dict(x, "A"), &format!("{place}, tıklayınca"), Some(i), 0);
            b.events(Some(x), &place, Some(i)); b.events(up, &place, Some(i));
        }
    }
    a.each(|d| b.take(Some(d), "Başka bir yerde", None, 0));
    let line = |text: String, page: Option<usize>, state| Line { text, page: page.map(|p| p as i64), state };
    if b.found.is_empty() { return Ok(Report { title: "JavaScript yok".into(), lines: vec![line("Belgede çalıştırılabilir betik bulunmadı.".into(), None, Some("ok"))], text: None }) }
    let mut lines = vec![line("MED-PDF bunları çalıştırmaz. Tanıdığı hesap kalıplarını kendi yapar.".into(), None, None)];
    lines.extend(b.found.iter().map(|f| line(format!("{} ({} karakter)", f.place, len16(&f.code)), f.page, Some("info"))));
    let all = b.found.iter().map(|f| format!("// {}{}\n{}", f.place, f.page.map_or(String::new(), |p| format!(", sayfa {}", p + 1)), f.code)).collect::<Vec<_>>().join("\n\n");
    Ok(Report { title: format!("{} JavaScript parçası", b.found.len()), lines, text: Some(all) })
}

/// XFA formunun verisi ya da bütünü.
pub fn xfa(m: &'static Api, bytes: &[u8], whole: bool) -> R<Option<Bytes>> {
    let a = Agac::load(m, bytes)?;
    let x = a.dict(a.root(), "AcroForm").map_or(&Object::Null, |f| a.get(f, "XFA"));
    if let Some(s) = stream(x) {
        let all = decoded(s);
        if whole { return Ok(Some(Bytes(all))) }
        let t = String::from_utf8_lossy(&all);
        const END: &str = "</xfa:datasets>";
        return Ok(t.find("<xfa:datasets").and_then(|i| t.rfind(END).filter(|j| *j > i).map(|j| Bytes(t[i..j + END.len()].as_bytes().to_vec()))))
    }
    let parts: Vec<Vec<u8>> = list(x).map_or(vec![], |l| l.chunks_exact(2).filter(|c| whole || text(a.at(&c[0])) == "datasets").filter_map(|c| stream(a.at(&c[1])).map(decoded)).collect());
    Ok((!parts.is_empty()).then(|| Bytes(parts.concat())))
}

/// Ad ağacındaki bütün kayıtlar.
fn tree<'a>(a: &'a Agac, key: &str) -> Vec<(String, &'a Object)> {
    fn walk<'a>(a: &'a Agac, d: &'a Dictionary, seen: &mut HashSet<*const Dictionary>, out: &mut Vec<(String, &'a Object)>) {
        if !seen.insert(d) { return }
        for c in a.list(d, "Names").into_iter().flat_map(|l| l.chunks_exact(2)) { out.push((text(a.at(&c[0])), a.at(&c[1]))) }
        for k in a.list(d, "Kids").into_iter().flatten() { if let Some(d) = dict(a.at(k)) { walk(a, d, seen, out) } }
    }
    let mut out = vec![];
    if let Some(d) = a.dict(a.root(), "Names").and_then(|d| a.dict(d, key)) { walk(a, d, &mut HashSet::new(), &mut out) }
    out
}
struct Hedef { name: String, dest: Vec<Object>, page: i64 }
fn destinations(a: &Agac) -> Vec<Hedef> {
    let pages = a.pages();
    let old = a.dict(a.root(), "Dests").into_iter().flat_map(|d| d.iter()).map(|(k, v)| (String::from_utf8_lossy(k).into_owned(), a.at(v)));
    tree(a, "Dests").into_iter().chain(old).filter_map(|(name, v)| {
        let dest = list(match v { Object::Dictionary(d) => a.get(d, "D"), v => v })?;
        let page = match dest.first()? { Object::Reference(r) => pages.iter().position(|p| p == r).map_or(-1, |i| i as i64), o => num(o).map_or(-1, |v| v as i64) };
        Some(Hedef { name, dest: dest.clone(), page })
    }).collect()
}
pub fn dests(m: &'static Api, bytes: &[u8]) -> R<Report> {
    let mut l = destinations(&Agac::load(m, bytes)?);
    l.sort_by(|a, b| a.page.cmp(&b.page).then_with(|| crate::sira::compare(&a.name, &b.name, false)));
    if l.is_empty() { return Ok(Report { title: "Adlandırılmış hedef yok".into(), lines: vec![Line { text: "Belgenin bir yerine ad verirsen dışarıdan dosya.pdf#ad biçiminde o yere bağlantı kurulabilir.".into(), ..Default::default() }], text: None }) }
    Ok(Report { title: format!("{} adlandırılmış hedef", l.len()), lines: l.into_iter().take(2000).map(|d| if d.page < 0 { Line { text: format!("{}: sayfası bulunamadı", d.name), page: None, state: Some("bad") } } else { Line { text: d.name, page: Some(d.page), state: None } }).collect(), text: None })
}
pub fn add_dest(m: &'static Api, bytes: &[u8], title: &str, page: usize, y: f64) -> R<Vec<u8>> {
    let mut a = Agac::load(m, bytes)?;
    let all = destinations(&a);
    if all.iter().any(|d| d.name == title) { return fail("Bu adla bir hedef zaten var.") }
    let Some(p) = a.pages().get(page).copied() else { return fail("Sayfa bulunamadı.") };
    let b = a.crop(p);
    // Dönük sayfada üst kenar başka bir eksene denk gelir; orada sayfanın bütünü gösterilir.
    let dest = if a.turn(p) != 0 { vec![Object::Reference(p), n("Fit")] } else { vec![Object::Reference(p), n("XYZ"), Object::Null, agac::real(b.y + b.h - y), Object::Null] };
    let mut rows: Vec<(Vec<u16>, Object, Vec<Object>)> = all.into_iter().map(|d| (d.name, d.dest)).chain([(title.to_string(), dest)]).map(|(t, d)| (t.encode_utf16().collect(), say(&t), d)).collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let names = a.add(agac::obj([("Names", Object::Array(rows.into_iter().flat_map(|r| [r.1, Object::Array(r.2)]).collect()))]));
    if a.dict(a.root(), "Names").is_none() { a.root_mut().set("Names", Dictionary::new()) }
    if let Some(d) = a.inner_mut(&agac::yol(["Names"])) { d.set("Dests", names) }
    a.root_mut().remove(b"Dests");
    a.finish(m)
}
