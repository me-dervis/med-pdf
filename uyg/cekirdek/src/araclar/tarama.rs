//! Tarama ve yazı tanıma. Uzun taramada sayfalar tek bir iş sürecinde, birçok iş parçacığında okunur.
use super::baglam::{Baglam, Cikti, message, plus};
use crate::ileti::{Bayt, Deger, Hata, Sonuc, hata};
use crate::ofis::scan_page;
use crate::pencere::{Soru, Tur};
use crate::surec::{NO_MEMORY, Ortam, Yardimci, durduruldu};
use crate::{dizi, nesne};
use serde::{Deserialize, de::IgnoredAny};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MB: f64 = 1048576.0;
/// Belge boyu dışında iş sürecinin kendisi (MB): dil verileri, PDFium.
const BASE: f64 = 100.0;
/// Bir PDFium kopyasının elinde tuttuğu görüntüler (MB): pas/src/oturum.rs `HELD` (32) ve onu aşıran son sayfa (~5). `HELD` değişince bu da değişir.
const COPY: f64 = 37.0;
/// Okumada kullanılan PDFium kopyası en çok bu kadardır.
const COPIES: usize = 8;
/// Bir iş parçacığının sayfa görüntüleri ve tanıma verisi (MB, ölçülen tepeden). Windows'un kendi motoru yalnızca arama katmanında okur; ötekileri Tesseract okur, eğri sayfada payı daha büyüktür.
fn each(kind: usize) -> f64 { if kind == LAYER && cfg!(windows) { 85.0 } else { 160.0 } }
#[derive(Clone, Copy)]
pub struct Makine { pub mac: bool, pub cores: usize, pub total: f64, pub free: f64 }
/// `deneme`: yalnızca test penceresinde açıktır; `MEDPDF_TEST_MAKINE=çekirdek,toplam,boş` (GB) başka bir bilgisayarı taklit eder.
fn machine(deneme: bool) -> Makine {
    if deneme && let Ok(m) = std::env::var("MEDPDF_TEST_MAKINE") && let [cores, total, free] = m.split(',').filter_map(|n| n.parse::<f64>().ok()).collect::<Vec<_>>()[..] { return Makine { mac: false, cores: cores as usize, total: total * 1024.0 * MB, free: free * 1024.0 * MB } }
    let mut s = sysinfo::System::new();
    s.refresh_memory();
    Makine { mac: cfg!(target_os = "macos"), cores: std::thread::available_parallelism().map_or(1, |n| n.get()), total: s.total_memory() as f64, free: s.available_memory() as f64 }
}
/// Kaç sayfa birlikte okunur: çekirdeklerin çoğu, belleğin de yettiği kadar. `bytes` belgenin boyu, `each` bir iş parçacığının belleğidir (MB).
pub fn crew_size(pages: usize, bytes: usize, each: f64, m: Makine) -> usize {
    let doc = bytes as f64 / MB;
    // macOS dosya önbelleğini dolu bellek sayar; “boş” değeri çoğu zaman birkaç yüz MB görünür. Orada toplam belleğin yarısı kullanılabilir kabul edilir.
    let free = (if m.mac { m.free.max(m.total * 0.5) } else { m.free }) / MB;
    // Ekip, boş yer çok olsa da belleğin yirmide birini aşmaz. Küçük bilgisayarda en az pay, yavaş okuyan Tesseract'a üç, Windows'un hızlı motoruna da üç sayfa düşecek kadardır. Belgenin kendisi ekip küçülünce azalmadığı için yalnızca boş yerden düşülür.
    let room = (m.total / MB / 20.0).max(if each > 100.0 { 600.0 } else { 400.0 }).min(free - 1024.0 - BASE - doc);
    // 16 iş parçacığından sonrası hızlandırmıyor, yalnızca bellek harcıyor (28 çekirdekte ölçüldü).
    let cores = if m.cores <= 4 { m.cores - 1 } else { m.cores * 7 / 10 };
    // Kopyaların tuttuğu görüntüler toplam belge boyunu aşmaz.
    let need = |n: usize| n as f64 * each + doc.min(n.min(COPIES) as f64 * COPY);
    (1..=pages.min(16).min(cores)).rev().find(|&n| need(n) <= room).unwrap_or(1)
}
/// Belleği yetmeyip kapanan ekip aynı boyda açılırsa yine kapanır; her düşüşte küçülür: 16, 8, 5, 4.
fn shrink(crew: usize, falls: usize) -> usize { (crew / (1 + falls)).max(1) }
/// Kalan süre, son sayfaların hızından; başta tahmin yapılmaz.
fn remaining(done: usize, total: usize, t: Duration) -> String {
    if done < 5 || t.as_millis() < 8000 { return String::new() }
    let s = t.as_secs_f64() / done as f64 * total.saturating_sub(done) as f64;
    if s < 50.0 { " · bir dakikadan az kaldı".into() } else { format!(" · yaklaşık {} dakika kaldı", (s / 60.0).round().max(1.0)) }
}
/// Bir sayfanın yanıtı: `state` 0 başladı, 1 bitti, 2 olmadı (`data` nedeni).
#[derive(Clone)]
pub struct Yanit { pub data: Bayt, pub picture: Bayt }
#[derive(Default)]
pub struct Sonuclar { pub done: BTreeMap<usize, Yanit>, pub failed: Vec<(usize, String)>, pub stopped: bool }

/// Ekibin açık süreci. Süreç kapanırsa `run` hata verir.
pub trait Ekip {
    fn open(&mut self, solo: bool) -> Sonuc<()>;
    /// `reply`: sayfa, durum, yanıt.
    fn run(&mut self, pages: &[usize], reply: &mut dyn FnMut(usize, u64, Yanit)) -> Sonuc<()>;
    fn fire(&mut self);
    fn tick(&self, done: usize);
    fn stopped(&self) -> bool;
}
/// Bir sayfanın hatası diğerlerini düşürmez. Yarım kalan ya da okunamayan sayfa temiz bir süreçte, tek başına bir kez daha denenir.
pub fn run_crew(pages: &[usize], o: &mut dyn Ekip) -> Sonuclar {
    let mut r = Sonuclar::default();
    let (mut queue, mut again, mut shut) = (pages.to_vec(), vec![], 0);
    while !o.stopped() && !(queue.is_empty() && again.is_empty()) {
        let solo = queue.is_empty();
        let now = std::mem::take(if solo { &mut again } else { &mut queue });
        let (mut left, mut busy): (BTreeSet<usize>, BTreeSet<usize>) = (now.iter().copied().collect(), BTreeSet::new());
        let mut why = "Bu sayfa okunamadı.".to_string();
        let opened = o.open(solo);
        let was_open = opened.is_ok();
        let mut bad: Vec<(usize, String)> = vec![];
        let e = opened.and_then(|_| {
            shut = 0;
            o.run(&now, &mut |page, state, a| {
                if state == 0 { busy.insert(page); return }
                busy.remove(&page);
                left.remove(&page);
                if state == 1 { r.done.insert(page, a); } else { bad.push((page, if a.data.is_empty() { "Bu sayfa okunamadı.".into() } else { String::from_utf8_lossy(&a.data).into() })) }
            })
        });
        if let Err(e) = e {
            why = e.message;
            if was_open { o.fire() }
            if o.stopped() { break }
            // Belge iki kez açılamadıysa sorun sayfalarda değildir.
            if !was_open { shut += 1; if shut > 1 { r.failed.extend(left.iter().chain(&queue).chain(&again).map(|p| (*p, why.clone()))); break } }
        }
        if o.stopped() { break }
        bad.extend(busy.iter().filter(|p| left.remove(p)).map(|p| (*p, why.clone())));
        // Süreç hiçbir sayfaya başlamadan kapandıysa sayfalar tek tek denenir; sonsuza dek dönülmez.
        if was_open && left.len() == now.len() { bad.extend(std::mem::take(&mut left).into_iter().map(|p| (p, why.clone()))) }
        if solo { r.failed.extend(bad); again.extend(left) } else { again.extend(bad.into_iter().map(|b| b.0)); queue.extend(left) }
        o.tick(r.done.len() + r.failed.len());
    }
    r.stopped = o.stopped();
    r
}
const READ: usize = 0;
const DRAW: usize = 1;
const LAYER: usize = 2;
/// Okuma süreci: belge bir kez açılır, sayfalar birlikte okunur. “Durdur”, bitmiş sayfaları atmaz.
struct Okuma<'a> { c: &'a Baglam<'a>, count: usize, /** Notlar ve form kutuları okunmaz. */ bare: bool, h: Arc<Mutex<Option<Arc<Yardimci>>>>, solo: bool, /** Ekip kaç kez bellek yetmediği için kapandı. */ falls: usize, stopped: Arc<AtomicBool>, _k: crate::surec::Kayit<'a>, tasks: BTreeMap<usize, Deger>, kind: usize, title: &'static str, range: (f64, f64), from: Instant }
impl<'a> Okuma<'a> {
    fn new(c: &'a Baglam<'a>, count: usize, bare: bool) -> Okuma<'a> {
        let (h, stopped) = (Arc::<Mutex<Option<Arc<Yardimci>>>>::default(), Arc::new(AtomicBool::new(false)));
        let ort: &'a Ortam = c.ort;
        let _k = { let (h, s) = (h.clone(), stopped.clone()); ort.stoppable(move || { s.store(true, Ordering::SeqCst); if let Some(h) = &*h.lock().unwrap() { h.surec.kill() } }) };
        Okuma { c, count, bare, h, solo: false, falls: 0, stopped, _k, tasks: BTreeMap::new(), kind: 0, title: "", range: (0.0, 0.0), from: Instant::now() }
    }
    fn pages(&mut self, kind: usize, tasks: Vec<(usize, Deger)>, title: &'static str, range: (f64, f64)) -> Sonuclar {
        let pages: Vec<usize> = tasks.iter().map(|t| t.0).collect();
        (self.kind, self.title, self.range, self.from, self.tasks) = (kind, title, range, Instant::now(), tasks.into_iter().collect());
        self.tick(0);
        run_crew(&pages, self)
    }
    /// Tek başına okunurken yetmeyen bellek o sayfanın sorunudur; ekibi küçültmez.
    fn fell(&mut self, e: &Hata) { if e.code == "MEMORY" && !self.solo { self.falls += 1 } }
}
impl Ekip for Okuma<'_> {
    fn open(&mut self, solo: bool) -> Sonuc<()> {
        if self.solo == solo && self.h.lock().unwrap().as_ref().is_some_and(|h| !h.dead()) { return Ok(()) }
        self.fire();
        let v = self.c.doc()?.version();
        let h = Arc::new(Yardimci::start(self.c.ort, true)?);
        *self.h.lock().unwrap() = Some(h.clone());
        self.solo = solo;
        if self.stopped() { h.surec.kill() }
        let crew = if solo { 1 } else { shrink(crew_size(self.count, v.bytes.len(), each(self.kind), machine(self.c.ort.deneme)), self.falls) };
        h.call("scanOpen", dizi![v.bytes, v.password, self.c.str("langs"), self.bare, crew], |_| {}, |_| {}).inspect_err(|e| { self.fell(e); h.surec.kill() })?;
        Ok(())
    }
    fn run(&mut self, pages: &[usize], reply: &mut dyn FnMut(usize, u64, Yanit)) -> Sonuc<()> {
        let h = self.h.lock().unwrap().clone().ok_or("Okuma süreci kapalı.")?;
        let list: Vec<Deger> = pages.iter().map(|p| self.tasks[p].clone()).collect();
        // Sayaç, önceki turlarda biten sayfaları da içerir.
        let base = self.tasks.len() - pages.len();
        let mut n = 0;
        h.call("scanRun", dizi![self.kind, list], |r| {
            let (page, state) = (r.v["page"].as_u64().unwrap_or(0) as usize, r.v["state"].as_u64().unwrap_or(2));
            reply(page, state, Yanit { data: r.get("data").bytes().unwrap_or_default(), picture: r.get("picture").bytes().unwrap_or_default() });
            if state != 0 { n += 1; self.tick(base + n) }
        }, |_| {}).inspect_err(|e| self.fell(e)).map(|_| ())
    }
    fn fire(&mut self) { if let Some(h) = self.h.lock().unwrap().take() { h.surec.kill() } }
    fn tick(&self, n: usize) {
        let total = self.tasks.len();
        self.c.ort.tell(&format!("{}: {n} / {total} sayfa{}", self.title, remaining(n, total, self.from.elapsed())), self.range.0 + (self.range.1 - self.range.0) * n as f64 / total.max(1) as f64)
    }
    fn stopped(&self) -> bool { self.stopped.load(Ordering::SeqCst) }
}
impl Drop for Okuma<'_> { fn drop(&mut self) { self.fire() } }

fn problems<'a>(l: impl IntoIterator<Item = &'a (usize, String)>) -> Vec<Value> { l.into_iter().map(|(p, why)| json!({ "page": p, "text": if why == NO_MEMORY { "Bellek yetmediği için bu sayfa okunamadı. Diğer programları kapatıp bu sayfayı yeniden dene." } else { "Bu sayfa okunamadı, olduğu gibi bırakıldı." }, "state": "bad" })).collect() }
/// Hiçbir sayfa bitmediyse neden bitmediği söylenir.
fn none(r: &Sonuclar) -> Sonuc<()> {
    if !r.done.is_empty() { return Ok(()) }
    if r.stopped { return Err::<(), Hata>(durduruldu()) }
    match r.failed.first() { Some(f) => hata(f.1.clone()), None => Ok(()) }
}
fn parse(y: &Yanit) -> Value { serde_json::from_slice(&y.data).unwrap_or(Value::Null) }
/// Hazırlanan sayfanın burada bakılan alanları. Sözcükler yalnızca sayılır; motora okunduğu baytlarla gider.
#[derive(Deserialize)]
struct Ozet { dpi: f64, #[serde(default)] confidence: f64, #[serde(default)] skipped: u64, #[serde(default)] formulas: u64, words: Vec<IgnoredAny> }
fn f64_at(b: &[u8], i: usize) -> f64 { b.get(i * 8..i * 8 + 8).map_or(0.0, |s| f64::from_le_bytes(s.try_into().unwrap())) }
/// Okunan sayfanın başında tiplerin uyumsuzluğu ve sözcük sayısı durur.
fn word_count(raw: &[u8]) -> f64 { f64_at(raw, 1 + f64_at(raw, 0) as usize) }
/// Belge çoğunlukla tek yazı tipiyle yazılır; çok yazılı sayfaların sözü daha ağırdır.
fn common_font(pages: &[Bayt]) -> usize {
    let mut sum: Vec<f64> = vec![];
    for p in pages { let n = f64_at(p, 0) as usize; if sum.len() < n { sum.resize(n, 0.0) } for (i, s) in sum.iter_mut().enumerate().take(n) { *s += f64_at(p, 1 + i) * word_count(p) } }
    (0..sum.len()).fold(0, |a, i| if sum[i] < sum[a] { i } else { a })
}
const EMPTY: &str = "Bu sayfalarda okunabilen bir yazı bulunamadı";
fn with_report(r: Value, title: &str, lines: Vec<Value>) -> Cikti { Ok(Some(if lines.is_empty() { r } else { plus(r, json!({ "report": { "title": title, "lines": lines } })) })) }

pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "ocr" => ocr(c), "scanEdit" => scan_edit(c), "scan" => scan(c),
    "cleanScan" => (|| c.edit(json!({ "type": "cleanScan", "pages": c.pages()?, "mode": c.str("mode") }), "Sayfalar temizlendi"))(),
    _ => return None
}) }
fn ocr(c: &Baglam) -> Cikti {
    let _az = c.ort.thrift();
    let (d, mut pages) = (c.doc()?, c.pages()?);
    if c.on("skip") { let v = d.version(); pages = c.work("textless", dizi![v.bytes, v.password, json!(pages)])?.to()? }
    if pages.is_empty() { return message("Bu sayfalarda seçilebilir yazı zaten var. Yine de istersen “Yazısı olan sayfaları atla” seçeneğini kapat") }
    if !c.allowed()? { return Ok(None) }
    let mut r = Okuma::new(c, pages.len(), false).pages(LAYER, pages.iter().map(|p| (*p, json!({ "page": p, "deskew": c.on("deskew") }).into())).collect(), "Yazılar tanınıyor", (0.0, 98.0));
    none(&r)?;
    let done: Vec<(usize, Value)> = std::mem::take(&mut r.done).into_iter().map(|(p, y)| (p, parse(&y))).collect();
    let n = done.len();
    let words: u64 = done.iter().filter_map(|p| p.1["words"].as_u64()).sum();
    if words == 0 { return message(EMPTY) }
    c.ort.tell("Yazılar sayfalara ekleniyor", 100.0);
    let mut list: Vec<Deger> = done.iter().filter(|p| p.1["angle"].as_f64().unwrap_or(0.0) != 0.0).map(|(p, o)| json!({ "type": "straighten", "page": p, "angle": o["angle"] }).into()).collect();
    if !c.on("skip") { list.push(json!({ "type": "removeOverlay", "tag": "ocr", "pages": done.iter().map(|p| p.0).collect::<Vec<_>>(), "quiet": true }).into()) }
    let mut lines = problems(&r.failed);
    for (p, o) in &done { let f = o["confidence"].as_f64().unwrap_or(0.0); if o["words"] != 0 && f < 70.0 { lines.push(json!({ "page": p, "text": format!("Güven yüzde {}. Yazı tanıma hataları olabilir; sayfayı gözünle kontrol et.", f.round()), "state": "bad" })) } }
    let sizes = c.sizes()?;
    // Sözcükler elden ele geçer; belge yazılırken burada kopyaları durmaz.
    let (at, laid): (Vec<usize>, Vec<Value>) = done.into_iter().filter(|p| p.1["items"].as_array().is_some_and(|a| !a.is_empty())).map(|(p, mut o)| (p, json!({ "w": sizes[p].width, "h": sizes[p].height, "items": o["items"].take() }))).unzip();
    let pdf = c.work("overlay", dizi![Value::Array(laid)])?;
    list.push(nesne!{ "type": "overlay", "tag": "ocr", "under": false, "pdf": pdf, "pages": json!(at.iter().enumerate().map(|(i, p)| json!({ "page": p, "source": i })).collect::<Vec<_>>()) });
    let state = d.edit(nesne!{ "type": "many", "edits": list }, false)?;
    let told = if r.stopped { format!("Durduruldu. {n} sayfada {words} sözcük tanındı, kalan {} sayfa olduğu gibi", pages.len() - n) } else { format!("{words} sözcük tanındı") };
    with_report(json!({ "state": state, "message": told }), "Bazı sayfalar zor okundu", lines)
}
fn scan_edit(c: &Baglam) -> Cikti {
    let _az = c.ort.thrift();
    let d = c.doc()?;
    let v = d.version();
    let pages: Vec<usize> = c.work("scannedPages", dizi![v.bytes, v.password, json!(c.pages()?)])?.to()?;
    if pages.is_empty() { return message("Bu sayfaların yazıları zaten düzenlenebiliyor") }
    if !c.allowed()? { return Ok(None) }
    let mut reading = Okuma::new(c, pages.len(), true);
    let mut r = reading.pages(READ, pages.iter().map(|p| (*p, json!({ "page": p }).into())).collect(), "Sayfalar okunuyor", (0.0, 90.0));
    none(&r)?;
    // Yazı tipi bütün belgeye bakılarak seçilir; bu yüzden sayfalar ikinci bir adımda hazırlanır.
    let read: Vec<(usize, Bayt)> = std::mem::take(&mut r.done).into_iter().filter(|(_, y)| word_count(&y.data) != 0.0).map(|(p, y)| (p, y.data)).collect();
    if read.is_empty() { return message(EMPTY) }
    let font = common_font(&read.iter().map(|p| p.1.clone()).collect::<Vec<_>>());
    // Okuma durdurulduysa biten sayfalar yeni bir süreçte hazırlanır.
    if r.stopped { reading = Okuma::new(c, read.len(), true) }
    let mut made = reading.pages(DRAW, read.into_iter().map(|(p, raw)| (p, nesne!{ "page": p, "raw": raw, "font": font })).collect(), "Sayfalar hazırlanıyor", (90.0, 98.0));
    drop(reading);
    none(&made)?;
    let full: Vec<(usize, Ozet, Yanit)> = std::mem::take(&mut made.done).into_iter().filter_map(|(p, y)| Some((p, serde_json::from_slice::<Ozet>(&y.data).ok().filter(|o| !o.words.is_empty())?, y))).collect();
    let n = full.len();
    if n == 0 { return message(EMPTY) }
    c.ort.tell(if n > 200 { "Yazılar sayfalara yerleştiriliyor. Uzun belgede birkaç dakika sürebilir" } else { "Yazılar sayfalara yerleştiriliyor" }, 100.0);
    let mut lines = problems(r.failed.iter().chain(&made.failed));
    let mut kept = 0;
    let mut list = vec![];
    for (p, Ozet { dpi, confidence: f, skipped, formulas, .. }, y) in full {
        if f < 88.0 || skipped > 8 { lines.push(json!({ "page": p, "text": format!("Yazı tanıma güveni yüzde {}.{}", f.round(), if skipped > 0 { format!(" Okunamayan {skipped} parça görüntü olarak bırakıldı.") } else { String::new() }), "state": "bad" })) }
        kept += formulas;
        list.push(nesne!{ "type": "lift", "page": p, "dpi": dpi, "read": y.data, "picture": y.picture });
    }
    let note = if kept > 0 { format!(". {kept} formül bozulmasın diye görüntü olarak bırakıldı") } else { String::new() };
    let state = d.edit(nesne!{ "type": "many", "edits": list }, false)?;
    let told = if r.stopped || made.stopped { format!("Durduruldu. {n} sayfa düzenlenebilir oldu, kalanı olduğu gibi. İstemezsen geri al{note}") } else { format!("{n} sayfa düzenlenebilir oldu. Sayıları ve adları aslıyla karşılaştır{note}") };
    with_report(json!({ "state": state, "message": told }), "Bu sayfaları gözünle kontrol et", lines)
}
fn scan(c: &Baglam) -> Cikti {
    let mut images: Vec<Deger> = vec![];
    loop {
        match scan_page(c.ort)? {
            None => return message("Bağlı bir tarayıcı bulunamadı. Tarayıcının açık olduğunu ve sürücüsünün kurulu olduğunu denetle"),
            Some(b) if b.is_empty() => { if images.is_empty() { return Ok(None) } break }
            Some(b) => images.push(b.into())
        }
        if c.ort.pencere.ask(&Soru { kind: Tur::Soru, message: format!("{} sayfa tarandı. Bir sayfa daha var mı?", images.len()), detail: String::new(), buttons: &["Bir sayfa daha tara", "Bitir"], default: 0, cancel: 1 }) != 0 { break }
    }
    let n = images.len();
    Ok(Some(plus(c.open("tarama.pdf", c.work("imagesToPdf", dizi![images, "fit"])?.bytes()?)?, json!({ "message": format!("{n} sayfa tarandı") }))))
}
#[cfg(test)]
mod tests {
    use super::*;
    /// Her sayfa için sırayla uygulanan davranışlar: 'o' okunur, 'x' hata verir, '!' süreci düşürür.
    struct Sahte { plan: BTreeMap<usize, &'static str>, tries: BTreeMap<usize, usize>, open: bool, opens: Vec<bool>, broken: bool }
    impl Ekip for Sahte {
        fn open(&mut self, solo: bool) -> Sonuc<()> { self.opens.push(solo); if self.broken { return hata("açılmadı") } self.open = true; Ok(()) }
        fn run(&mut self, pages: &[usize], reply: &mut dyn FnMut(usize, u64, Yanit)) -> Sonuc<()> {
            for p in pages {
                let y = |s: &str| Yanit { data: Arc::new(s.as_bytes().to_vec()), picture: Arc::default() };
                let t = self.tries.entry(*p).or_default();
                let what = self.plan.get(p).unwrap_or(&"o").chars().nth(*t).unwrap_or('o');
                *t += 1;
                reply(*p, 0, y(""));
                match what { 'o' => reply(*p, 1, y("a")), 'x' => reply(*p, 2, y("bozuk")), _ => return hata("düştü") }
            }
            Ok(())
        }
        fn fire(&mut self) { self.open = false }
        fn tick(&self, _: usize) {}
        fn stopped(&self) -> bool { false }
    }
    fn go(plan: &[(usize, &'static str)], broken: bool) -> (Sonuclar, Sahte) { let mut s = Sahte { plan: plan.iter().copied().collect(), tries: BTreeMap::new(), open: false, opens: vec![], broken }; (run_crew(&[0, 1, 2, 3], &mut s), s) }
    #[test]
    fn one_bad_page_does_not_stop_the_others() {
        let (r, s) = go(&[(1, "xx"), (2, "x")], false);
        assert_eq!((r.done.len(), r.failed), (3, vec![(1, "bozuk".into())]));
        assert_eq!(s.opens, [false, true]);
        let (r, _) = go(&[(1, "!"), (3, "!!")], false);
        assert_eq!((r.done.keys().copied().collect::<Vec<_>>(), r.failed), (vec![0, 1, 2], vec![(3, "düştü".into())]));
    }
    #[test]
    fn unopenable_document_ends_after_two_tries() {
        let (r, s) = go(&[], true);
        assert_eq!((r.failed.len(), s.opens.len()), (4, 2));
    }
    #[test]
    fn crew_fits_memory() {
        const GB: f64 = 1024.0 * MB;
        let m = |cores, total: f64, free: f64| Makine { mac: false, cores, total: total * GB, free: free * GB };
        // Sırayla: yalnızca arama katmanı (Windows'un motoru) ve düzenlenebilir yapma (Tesseract).
        let both = |pages, bytes: f64, m| (crew_size(pages, bytes as usize, 85.0, m), crew_size(pages, bytes as usize, 160.0, m));
        let (small, medium, large) = (m(8, 8.0, 3.0), m(16, 16.0, 8.0), m(28, 32.0, 17.0));
        // Belge 20, 76, 130 ve 288 MB.
        let row = |m| [20.0, 76.0, 130.0, 288.0].map(|b| both(900, b * MB, m));
        assert_eq!(row(small), [(4, 3), (3, 3), (3, 3), (3, 3)]);
        assert_eq!(row(medium), [(9, 4), (8, 4), (8, 4), (6, 4)]);
        assert_eq!(row(large), [(16, 10), (16, 9), (16, 9), (15, 8)]);
        assert_eq!(both(3, 40e6, large), (3, 3));
        assert_eq!(both(900, 2e9, large), (15, 8));
        // Boş yer azsa toplam bellek ne olursa olsun tek sayfa okunur; tek çekirdek de yeter.
        assert_eq!((both(900, 40e6, m(28, 32.0, 1.1)), both(900, 0.0, m(1, 32.0, 17.0))), ((1, 1), (1, 1)));
        let mac = |total: f64| crew_size(900, 40_000_000, 160.0, Makine { mac: true, ..m(8, total, 0.1) });
        assert_eq!((mac(8.0), mac(16.0)), (3, 4));
    }
    #[test]
    fn only_the_system_engine_is_light() { assert_eq!((each(LAYER), each(READ), each(DRAW)), (if cfg!(windows) { 85.0 } else { 160.0 }, 160.0, 160.0)) }
    /// Sözcükleri olmayan ya da çözülemeyen sayfa atlanır; ötekilerin sözcükleri burada açılmaz.
    #[test]
    fn prepared_page_is_only_counted() {
        let o = |s: &str| serde_json::from_str::<Ozet>(s).ok().map(|o| (o.dpi, o.confidence, o.skipped, o.formulas, o.words.len()));
        assert_eq!(o(r#"{"formulas":2,"dpi":200,"angle":0,"confidence":91.5,"skipped":9,"words":[{"text":"a"},{"text":"b"}],"rules":[]}"#), Some((200.0, 91.5, 9, 2, 2)));
        assert_eq!((o(r#"{"dpi":200,"words":[]}"#), o(r#"{"dpi":200}"#), o("bozuk")), (Some((200.0, 0.0, 0, 0, 0)), None, None));
    }
    #[test]
    fn crew_shrinks_after_each_fall() {
        assert_eq!([0, 1, 2, 3, 20].map(|n| shrink(16, n)), [16, 8, 5, 4, 1]);
        assert_eq!([0, 1, 2].map(|n| shrink(3, n)), [3, 1, 1]);
    }
    #[test]
    fn report_tells_when_memory_ran_out() {
        let l = problems(&[(4, NO_MEMORY.to_string()), (7, "düştü".to_string())]);
        assert_eq!((&l[0]["page"], &l[0]["text"]), (&json!(4), &json!("Bellek yetmediği için bu sayfa okunamadı. Diğer programları kapatıp bu sayfayı yeniden dene.")));
        assert_eq!((&l[1]["page"], &l[1]["text"]), (&json!(7), &json!("Bu sayfa okunamadı, olduğu gibi bırakıldı.")));
        let all = Sonuclar { failed: vec![(0, NO_MEMORY.into())], ..Default::default() };
        assert_eq!(none(&all).unwrap_err().message, NO_MEMORY);
    }
}
