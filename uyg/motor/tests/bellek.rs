//! Bellek için bırakılan ve yeniden açılan süreçler belgeyi bozmaz. Gerçek çekirdek ve gerçek motor süreçleriyle çalışır; belgeler burada üretilir.
use cekirdek::araclar::baglam::png;
use cekirdek::belge::{Ac, Belge};
use cekirdek::ileti::{Bayt, Deger, Sonuc, hata};
use cekirdek::pencere::{Hedef, Pano, Pencere, Secim, Soru, WebSecenek};
use cekirdek::surec::{Ortam, Surum};
use cekirdek::uygulama::Uygulama;
use cekirdek::{dizi, nesne};
use lopdf::{Document, LoadOptions, Object, Stream, dictionary};
use motor::katman::{Defter, Item, Sheet, overlay};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

type Kanca = Box<dyn FnOnce() + Send>;
/// Soruları onaylayan pencere. `kanca`, yazı tanıma başlayınca bir kez çalışır.
#[derive(Default)]
struct Sahte { kanca: Mutex<Option<Kanca>> }
impl Pencere for Sahte {
    fn ask(&self, _: &Soru) -> usize { 0 }
    fn pick(&self, _: &Secim) -> Vec<PathBuf> { vec![] }
    fn save(&self, _: &str, _: Option<(&str, &str)>) -> Option<PathBuf> { None }
    fn send(&self, channel: &str, v: &Value) {
        if channel != "tool:progress" || !v["text"].as_str().is_some_and(|t| t.starts_with("Yazılar tanınıyor")) { return }
        let k = self.kanca.lock().unwrap().take();
        if let Some(f) = k { f() }
    }
    fn open_path(&self, _: &Path) -> bool { false }
    fn open_url(&self, _: &str) -> bool { false }
    fn show_in_folder(&self, _: &Path) {}
    fn clipboard(&self) -> Pano { Pano::Bos }
    fn copy_image(&self, _: usize, _: usize, _: Vec<u8>) -> Sonuc<()> { Ok(()) }
    fn web_pdf(&self, _: &Hedef, _: WebSecenek) -> Sonuc<Vec<u8>> { hata("yok") }
    fn print(&self, _: &Arc<Belge>) -> Sonuc<()> { Ok(()) }
    fn full_screen(&self, _: bool) {}
    fn theme(&self, _: bool) {}
    fn close(&self) {}
    fn quit(&self) {}
}
fn root() -> PathBuf { Path::new(env!("CARGO_MANIFEST_DIR")).join("../..") }
/// Kendi veri klasörüyle açılan uygulama; test bitince belgeleri kapatır ve klasörü siler.
struct Deneme { app: Arc<Uygulama>, win: Arc<Sahte>, dir: PathBuf }
impl Drop for Deneme { fn drop(&mut self) { self.app.exit(); let _ = std::fs::remove_dir_all(&self.dir); } }
fn start() -> Deneme {
    static YEREL: OnceLock<PathBuf> = OnceLock::new();
    static NO: AtomicUsize = AtomicUsize::new(0);
    let (os, lib) = if cfg!(windows) { ("win32", "embedpdf.dll") } else if cfg!(target_os = "macos") { ("darwin", "libembedpdf.dylib") } else { ("linux", "libembedpdf.so") };
    let yerel = YEREL.get_or_init(|| {
        // Motor süreçleri bunları buradan alır; ilk süreçten önce, bir kez yazılır.
        if std::env::var_os("MEDPDF_DIL").is_none() { unsafe { std::env::set_var("MEDPDF_DIL", root().join("yerel/dil")) } }
        // Burada tanıma değil belge sınanır: her bilgisayarda aynı motor okur. MEDPDF_YERLESIK=1, Windows'un kendi motoruyla dener.
        if std::env::var_os("MEDPDF_YERLESIK").is_none() { unsafe { std::env::set_var("MEDPDF_TESSERACT", "1") } }
        let from = std::env::var_os("MEDPDF_YEREL").map_or_else(|| root().join(format!("yerel/{os}-{}", if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" })), PathBuf::from).join(lib);
        let bytes = std::fs::read(&from).unwrap_or_else(|e| panic!("PDFium yok: {} (yerel/kur.sh ya da MEDPDF_YEREL): {e}", from.display()));
        // Tarama, PDFium'un yanındaki kopyalarını ister; paketteki gibi burada da kurulur (paket.mjs).
        let to = Path::new(env!("CARGO_TARGET_TMPDIR")).join("pdfium");
        std::fs::create_dir_all(&to).unwrap();
        for name in std::iter::once(lib.to_string()).chain((1..=3).map(|i| lib.replace('.', &format!("-{i}.")))) {
            if std::fs::read(to.join(&name)).ok().as_ref() != Some(&bytes) { std::fs::write(to.join(&name), &bytes).unwrap() }
        }
        to
    });
    let dir = std::env::temp_dir().join(format!("medpdf-bellek-{}-{}", std::process::id(), NO.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&dir).unwrap();
    let win = Arc::new(Sahte::default());
    let ort = Ortam::new(env!("CARGO_BIN_EXE_medpdf-motor").into(), yerel.join(lib), dir.join("veri"), dir.join("gecici"), dir.clone(), "0.0.0", true, win.clone());
    Deneme { app: Uygulama::new(ort), win, dir }
}
impl Deneme {
    fn open(&self, bytes: impl Into<Bayt>, password: &str) -> Arc<Belge> {
        let r = self.app.open_bytes("deneme.pdf", None, bytes.into(), password).unwrap();
        assert_eq!(r["status"], "ok", "{r}");
        self.app.need(r["doc"]["id"].as_str().unwrap()).unwrap()
    }
    fn tool(&self, id: &str, d: &Belge, values: Value) -> Value { self.app.call("tool:run", &dizi![id, &d.id[..], json!({ "values": values })]).unwrap().v }
    /// Her öge bir sayfadır: satırları ve eğikliği (derece). Sayfalar 200 dpi görüntü olur.
    fn scan(&self, pages: &[(&[&str], f64)]) -> Vec<u8> {
        let (w, h) = (420.0, 595.0);
        let sheets: Vec<Sheet> = pages.iter().map(|(lines, angle)| {
            let (sin, cos) = angle.to_radians().sin_cos();
            let at = |k: usize| { let (x, y) = (50.0 - w / 2.0, 120.0 + k as f64 * 50.0 - h / 2.0); (w / 2.0 + x * cos + y * sin, h / 2.0 - x * sin + y * cos) };
            Sheet { w, h, items: lines.iter().enumerate().map(|(k, l)| { let (x, y) = at(k); text(l, x, y, *angle, false) }).collect() }
        }).collect();
        let d = Belge::open(&self.app.ort, Ac { bytes: overlay(&sheets).ok().unwrap().into(), ..Default::default() }, None).unwrap();
        let images: Vec<Deger> = (0..pages.len()).map(|i| { let (w, h, px) = draw(&d, i, 200.0 / 72.0); png(w, h, &px).unwrap().into() }).collect();
        d.close();
        self.app.ort.work("imagesToPdf", dizi![images, "fit"]).unwrap().bytes().unwrap().to_vec()
    }
}
fn text(t: &str, x: f64, y: f64, angle: f64, hidden: bool) -> Item { Item::Text { text: t.into(), x, y, size: 15.0, color: None, opacity: None, angle: Some(angle), align: None, bold: false, hidden, width: None } }
fn draw(d: &Belge, page: usize, scale: f64) -> (usize, usize, Vec<u8>) {
    let r = d.motor.ask("render", dizi![page, scale, false, false, false, false]).unwrap();
    (r.get("width").to().unwrap(), r.get("height").to().unwrap(), r.get("data").bytes().unwrap().to_vec())
}
fn runs(d: &Belge, page: usize) -> Vec<Value> { d.motor.get("text", dizi![page]).unwrap() }
fn words(d: &Belge, page: usize) -> String { runs(d, page).iter().map(|r| r["text"].as_str().unwrap()).collect::<Vec<_>>().join(" ") }
fn note(page: usize, t: &str) -> Value { json!({ "type": "notes", "notes": [{ "page": page, "color": [250, 200, 0], "kind": "comment", "x": 300.0, "y": 300.0, "text": t }], "author": "Deneme" }) }
/// Belgedeki bütün yorumların yazısı.
fn notes(d: &Belge) -> Vec<String> { d.scan("notes").unwrap().iter().map(|n| n["text"].as_str().unwrap_or("").to_string()).collect() }
/// Boş duran süreç bırakılana dek bekler; bırakılmazsa test kalır.
fn released(l: &[&Arc<Belge>]) {
    let t = Instant::now();
    while l.iter().any(|d| d.motor.pid().is_some()) { assert!(t.elapsed() < Duration::from_secs(10), "boş süreç bırakılmadı"); std::thread::sleep(Duration::from_millis(50)) }
}
/// Belgedeki resimlerin dosyada duran baytları (şifresi çözülmüş, sıkıştırması açılmamış).
fn images(pdf: &[u8], password: &str) -> Vec<Vec<u8>> {
    let d = Document::load_mem_with_options(pdf, LoadOptions { password: (!password.is_empty()).then(|| password.into()), ..Default::default() }).unwrap();
    let mut l: Vec<Vec<u8>> = d.objects.values().filter_map(|o| o.as_stream().ok()).filter(|s| s.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|n| n == b"Image")).map(|s| s.content.clone()).collect();
    l.sort();
    l
}

/// Eğiklik Windows'un motoruyla en az yedi, Tesseract ile en az beş satırdan ölçülür.
const LINES: [&[&str]; 3] = [
    &["Ankara şubesinin raporu bugün hazırlandı", "Toplam satış geçen yıldan daha fazla oldu", "Kalan ürünler ana depoya geri alındı", "Müdürlük bu sonucu olumlu buldu", "Yeni hedefler ocak ayında açıklanacak", "Personel sayısı aynı düzeyde tutulacak", "Gelecek toplantı şubat başında yapılacak", "Belge burada biter, başka sayfa bulunmaz"],
    &["Bursa deposu bu hafta tamamen doldu", "Sipariş listesi müdürlüğe hemen bildirildi", "Raflar yeni ürünler için boşaltıldı", "Nakliye için iki araç daha istendi", "Teslim tarihi pazartesi olarak kaldı", "Depo sorumlusu listeyi tekrar inceledi", "Eksik koliler akşama kadar tamamlanacak", "Kayıt burada biter, başka sayfa bulunmaz"],
    &["Konya yolu kar nedeniyle kapalı kaldı", "Araçlar yarın sabah merkeze dönecekler", "Haber bütün ekiplere telefonla verildi", "Bakım ekibi gece boyunca nöbet tutacak", "Durum sabah yeniden kontrol edilecek", "Yakıt durumu akşam ayrıca bildirilecek", "Zincirler bütün araçlara dağıtıldı", "Liste burada biter, başka sayfa bulunmaz"]
];
const OCR: fn() -> Value = || json!({ "langs": "tur+eng", "pages": "", "skip": true, "deskew": true });
/// Yazı tanıma tek harfte yanılabilir; satırların ilk sözcükleri sınamaya yeter.
fn has_lines(d: &Belge, page: usize) -> bool { let t = words(d, page); LINES[page].iter().all(|l| t.contains(l.split(' ').next().unwrap())) }

/// Öndeki ve arkadaki belgenin süreci tarama sürerken bırakılır; dönünce çizim, geri al, yinele ve kaydet çalışır.
#[test]
fn released_documents_come_back_unchanged() {
    let t = start();
    let pdf = t.scan(&[(LINES[0], 0.0), (LINES[1], 0.0)]);
    let (front, back, locked) = (t.open(pdf.clone(), ""), t.open(pdf.clone(), ""), t.open(pdf, ""));
    t.tool("protect", &locked, json!({ "user": "gizli", "owner": "yetki", "print": true, "change": true, "copy": true, "note": true }));
    let all = [&front, &back, &locked];
    for d in all { d.edit(note(0, "bir").into(), false).unwrap(); d.edit(note(1, "iki").into(), false).unwrap(); }
    let before: Vec<_> = all.iter().map(|d| (draw(d, 0, 1.0), draw(d, 1, 1.0), d.version().bytes)).collect();

    let scanning = t.app.ort.thrift();
    released(&all);
    for (d, b) in all.iter().zip(&before) { assert!((draw(d, 0, 1.0), draw(d, 1, 1.0), d.version().bytes) == *b, "çizim ya da belge değişti") }
    // Yeniden açılan süreç de bırakılır; değişiklik bu kez hiç okuma yapılmadan gelir.
    released(&all);
    front.edit(note(0, "üç").into(), false).unwrap();
    back.undo().unwrap();
    locked.undo().unwrap();
    drop(scanning);
    assert_eq!((notes(&front), notes(&back), notes(&locked)), (vec!["bir".into(), "üç".into(), "iki".into()], vec!["bir".to_string()], vec!["bir".to_string()]));

    // Buradan sonrası beklemeden: `kill`, boş süreci bırakmakla aynı işi yapar.
    for d in [&back, &locked] {
        d.motor.kill();
        d.redo().unwrap();
        assert_eq!(notes(d), ["bir", "iki"]);
        d.motor.kill();
        let file = t.dir.join(format!("{}.pdf", d.id));
        d.save(&file, "kayit.pdf").unwrap();
        assert!(!d.dirty());
        let again = t.open(std::fs::read(&file).unwrap(), if d.encrypted() { "gizli" } else { "" });
        assert_eq!((notes(&again), again.encrypted()), (vec!["bir".to_string(), "iki".into()], d.encrypted()));
        assert!(draw(&again, 0, 1.0) == draw(d, 0, 1.0));
    }
    while front.state()["canUndo"] == true { front.motor.kill(); front.undo().unwrap(); }
    assert!(notes(&front).is_empty());
}
/// Yazı tanıma sürerken süreç gider ve kullanıcı not ekler: ikisi de kalır, sırayla geri alınır.
#[test]
fn a_change_made_while_scanning_is_kept() {
    let t = start();
    let d = t.open(t.scan(&[(LINES[0], 0.0), (LINES[1], 0.0)]), "");
    let mine = d.clone();
    *t.win.kanca.lock().unwrap() = Some(Box::new(move || { mine.motor.kill(); mine.edit(note(1, "arada").into(), false).unwrap(); mine.motor.kill(); }));
    let r = t.tool("ocr", &d, OCR());
    assert!(t.win.kanca.lock().unwrap().is_none(), "araya girilemedi: {r}");
    assert_eq!((notes(&d), has_lines(&d, 0), has_lines(&d, 1), &r["state"]["revision"]), (vec!["arada".to_string()], true, true, &json!(2)));
    d.motor.kill();
    d.undo().unwrap();
    assert_eq!((notes(&d), words(&d, 0), words(&d, 1)), (vec!["arada".to_string()], String::new(), String::new()));
    d.undo().unwrap();
    assert!(notes(&d).is_empty());
}
/// `apply` yanıtı ile yeni sürümün yazılması arasında süreç yenilenirse eski baytlarla açılır; `accept` onu bırakmalı.
#[test]
fn accept_drops_a_process_opened_from_the_old_version() {
    let t = start();
    let mut l = Defter::new();
    l.page(300.0, 400.0, String::new(), "0 0 1 rg 20 20 90 90 re f");
    let d = t.open(l.file(), "");
    for (n, lost) in [false, true].into_iter().enumerate() {
        let old = d.version();
        let r = d.motor.apply(dizi![note(0, &n.to_string()), false]).unwrap();
        if lost { d.motor.kill(); assert_eq!(notes(&d), ["0"], "süreç eski sürümle açılmış olmalıydı"); }
        let bytes = if r.get("bytes").is_null() { Arc::new([&old.bytes[..r.get("base").to::<usize>().unwrap()], &r.get("tail").bytes().unwrap()[..]].concat()) } else { r.get("bytes").bytes().unwrap() };
        let pid = d.motor.pid();
        d.motor.accept(Surum { bytes, password: old.password });
        assert_eq!(d.motor.pid(), if lost { None } else { pid });
    }
    assert_eq!(notes(&d), ["0", "1"]);
    d.edit(note(0, "2").into(), false).unwrap();
    d.motor.kill();
    assert_eq!(notes(&d), ["0", "1", "2"]);
}
/// Sayfaya iliştirilmiş ekler sayfa yüklenmeden aranır; anahtarlar, eki sayfayı yükleyerek açan yolla aynı eki göstermeli.
#[test]
fn page_attachments_keep_their_keys() {
    let t = start();
    let mut l = Defter::new();
    for _ in 0..30 { l.page(300.0, 400.0, String::new(), "0 0 1 rg 20 20 90 90 re f") }
    let mut p = Document::load_mem(&l.file()).unwrap();
    let ids: Vec<_> = p.get_pages().into_values().collect();
    let mut clip = |name: &str, body: &str| {
        let f = p.add_object(Stream::new(dictionary! { "Type" => "EmbeddedFile" }, body.as_bytes().to_vec()));
        let name = Object::string_literal([&[0xfe, 0xff][..], &name.encode_utf16().flat_map(u16::to_be_bytes).collect::<Vec<_>>()].concat());
        dictionary! { "Type" => "Annot", "Subtype" => "FileAttachment", "Rect" => vec![10.into(), 10.into(), 30.into(), 30.into()], "FS" => dictionary! { "Type" => "Filespec", "F" => name.clone(), "UF" => name, "EF" => dictionary! { "F" => f } } }
    };
    let (a, b, c, e) = (clip("bir.txt", "ilk ek"), clip("iki.txt", "ikinci ek"), clip("üç ğış.txt", "üçüncü ek"), clip("dört.txt", ""));
    let plain = dictionary! { "Type" => "Annot", "Subtype" => "Text", "Rect" => vec![50.into(), 50.into(), 70.into(), 70.into()], "Contents" => Object::string_literal("yorum") };
    // Dolaylı, boş ve doğrudan girişler; dizinin kendisi de dolaylı olabilir. Son iki ek, 25 sayfalık parçaların iki yanındadır.
    let (plain, a, c) = (p.add_object(plain), p.add_object(a), p.add_object(c));
    let far = p.add_object(Object::Array(vec![plain.into(), c.into()]));
    for (i, annots) in [(0, Object::Array(vec![plain.into(), Object::Null, a.into(), b.into()])), (24, far.into()), (25, Object::Array(vec![e.into()]))] { p.get_dictionary_mut(ids[i]).unwrap().set("Annots", annots) }
    p.get_dictionary_mut(ids[24]).unwrap().set("Rotate", 90);
    let mut out = vec![];
    p.save_to(&mut out).unwrap();

    let d = t.open(out, "");
    d.edit(nesne!{ "type": "attach", "name": "belge.txt", "bytes": b"belge eki".to_vec() }, false).unwrap();
    let found = || -> Vec<(String, String, u64, String)> {
        d.scan("pageAttachments").unwrap().iter().map(|a| { let k = a["key"].as_str().unwrap(); (k.into(), a["name"].as_str().unwrap().into(), a["page"].as_u64().unwrap(), String::from_utf8(d.motor.ask("attachment", dizi![k]).unwrap().bytes().unwrap().to_vec()).unwrap()) }).collect()
    };
    let row = |k: &str, n: &str, p, b: &str| (k.to_string(), n.to_string(), p, b.to_string());
    let mut want = vec![row("p:0:2", "bir.txt", 0, "ilk ek"), row("p:0:3", "iki.txt", 0, "ikinci ek"), row("p:24:1", "üç ğış.txt", 24, "üçüncü ek"), row("p:25:0", "dört.txt", 25, "")];
    assert_eq!(found(), want);
    // Sayfaların yüklenmiş olması sonucu değiştirmez.
    for i in 0..30 { draw(&d, i, 0.2); }
    assert_eq!(found(), want);
    // Uygulamanın iliştirdiği ek de bulunur; süreç yenilenince de.
    d.edit(nesne!{ "type": "attachNote", "page": 3usize, "x": 40usize, "y": 40usize, "color": json!([250, 200, 0]), "file": nesne!{ "name": "yeni.txt", "bytes": b"yeni ek".to_vec() } }, false).unwrap();
    want.insert(2, row("p:3:0", "yeni.txt", 3, "yeni ek"));
    assert_eq!(found(), want);
    d.motor.kill();
    assert_eq!(found(), want);
    assert_eq!(d.info()["attachments"].as_array().unwrap().iter().map(|a| a["key"].as_str().unwrap()).collect::<Vec<_>>(), ["d:0"]);
}

/// Mürekkepli satır bantlarının boyu (nokta) ve mürekkebin seçilebilir yazıların altında kalan payı.
fn ink(d: &Belge, page: usize) -> (Vec<usize>, f64) {
    let (w, h, px) = draw(d, page, 1.0);
    let dark = |x: usize, y: usize| px[(y * w + x) * 4 + 1] < 128;
    let boxes: Vec<[f64; 4]> = runs(d, page).iter().map(|r| ["x", "y", "w", "h"].map(|k| r[k].as_f64().unwrap())).collect();
    let (mut bands, mut all, mut under, mut last) = (vec![], 0, 0, None);
    for y in 0..h {
        let row: Vec<usize> = (0..w).filter(|x| dark(*x, y)).collect();
        if row.is_empty() { continue }
        all += row.len();
        under += row.iter().filter(|x| boxes.iter().any(|b| (**x as f64) > b[0] - 3.0 && (**x as f64) < b[0] + b[2] + 3.0 && (y as f64) > b[1] - 3.0 && (y as f64) < b[1] + b[3] + 3.0)).count();
        // Harfin noktası ile gövdesi arasındaki boşluk satırı bölmez.
        match last { Some(l) if y - l <= 4 => *bands.last_mut().unwrap() += y - l, _ => bands.push(1) }
        last = Some(y);
    }
    (bands, under as f64 / all.max(1) as f64)
}
/// Eğri taranmış sayfalar düzelir, yazıları mürekkebin üstüne oturur, düz sayfa olduğu gibi kalır.
#[test]
fn skewed_pages_are_straightened_under_their_text() {
    let t = start();
    let pdf = t.scan(&[(LINES[0], 2.0), (LINES[1], 0.0), (LINES[2], -1.5)]);
    let d = t.open(pdf.clone(), "");
    let (first, flat) = (ink(&d, 0).0, draw(&d, 1, 1.0));
    assert!(first.iter().min().unwrap() > &20, "örnek sayfa eğri değil: {first:?}");
    let r = t.tool("ocr", &d, OCR());
    let check = |d: &Belge, how: &str| for i in 0..3 {
        let (bands, under) = ink(d, i);
        assert!(has_lines(d, i), "{how}, sayfa {i}: {}", words(d, i));
        assert!(bands.len() == LINES[i].len() && bands.iter().all(|b| *b <= 20), "{how}, sayfa {i} düz değil: {bands:?}");
        assert!(under > 0.97, "{how}, sayfa {i}: mürekkebin yalnızca {under:.3} kadarı yazının altında");
    };
    check(&d, "aranabilir");
    assert!(draw(&d, 1, 1.0) == flat, "düz sayfanın görüntüsü değişti");
    assert_eq!(images(&d.version().bytes, "").len(), 3, "{r}");
    d.motor.kill();
    check(&d, "aranabilir, yeni süreç");
    let file = t.dir.join("egri.pdf");
    d.save(&file, "egri.pdf").unwrap();
    check(&t.open(std::fs::read(&file).unwrap(), ""), "aranabilir, kayıtlı");
    d.undo().unwrap();
    assert_eq!((ink(&d, 0).0, words(&d, 0)), (first, String::new()));

    let e = t.open(pdf, "");
    t.tool("scanEdit", &e, json!({ "langs": "tur+eng", "pages": "" }));
    check(&e, "düzenlenebilir");
    e.motor.kill();
    check(&e, "düzenlenebilir, yeni süreç");
}

/// Çok sayfaya serilen arama katmanı lopdf ile yazılır; lopdf resimlerin baytlarını okumadığı için dosyadaki resimler eksilmemeli.
#[test]
fn text_layer_keeps_every_picture() {
    const N: usize = 20;
    let t = start();
    // Her sayfanın kendi, sıkışmayan görüntüsü.
    let mut x = 0x9e37_79b9_7f4a_7c15u64;
    let pics: Vec<Deger> = (0..N).map(|_| { let px: Vec<u8> = (0..60 * 80).flat_map(|_| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; let b = x.to_le_bytes(); [b[0], b[1], b[2], 255] }).collect(); png(60, 80, &px).unwrap().into() }).collect();
    let plain = t.app.ort.work("imagesToPdf", dizi![pics, "fit"]).unwrap().bytes().unwrap();
    let mut modern = vec![];
    Document::load_mem(&plain).unwrap().save_modern(&mut modern).unwrap();
    assert!(modern.windows(7).any(|w| w == b"/ObjStm"), "örnek belge sıkıştırılmış nesne taşımıyor");

    for kind in ["düz", "sıkıştırılmış", "imzalı", "şifreli"] {
        let d = t.open(if kind == "sıkıştırılmış" { modern.clone().into() } else { plain.clone() }, "");
        let size = d.pages()[0];
        if kind == "şifreli" { t.tool("protect", &d, json!({ "user": "gizli", "owner": "yetki", "print": true, "change": true, "copy": true, "note": true })); }
        if kind == "imzalı" {
            let key = std::fs::read(root().join("tests/sahte-sertifika/rsa.p12")).unwrap();
            let seal = nesne!{ "page": 0usize, "rect": json!({ "x": 20, "y": 20, "w": 60, "h": 30 }), "image": png(2, 2, &[0; 16]).unwrap(), "source": json!({ "kind": "file", "secret": "sahte" }) };
            d.sign(&seal, Some(key.into())).unwrap();
        }
        let password = if kind == "şifreli" { "gizli" } else { "" };
        let (old, looks) = (d.version().bytes, (0..N).map(|i| draw(&d, i, 1.0)).collect::<Vec<_>>());
        let had = images(&old, password);
        assert!(had.len() >= N && had.iter().filter(|b| b.len() > 14_000).count() == N, "{kind}: örnek resimler yok");

        let sheets: Vec<Sheet> = (0..N).map(|i| Sheet { w: size.width, h: size.height, items: vec![text(&format!("Sayfa{i}."), 20.0, 60.0, 0.0, true)] }).collect();
        let list = dizi![json!({ "type": "removeOverlay", "tag": "ocr", "pages": (0..N).collect::<Vec<_>>(), "quiet": true }), nesne!{ "type": "overlay", "tag": "ocr", "under": false, "pdf": overlay(&sheets).ok().unwrap(), "pages": json!((0..N).map(|i| json!({ "page": i, "source": i })).collect::<Vec<_>>()) }];
        d.edit(nesne!{ "type": "many", "edits": list }, false).unwrap();
        let new = d.version().bytes;
        assert!(new.starts_with(&old) && new.windows(6).any(|w| w == b"/MED0 "), "{kind}: katman dosyanın sonuna doğrudan yazılmadı");
        let good = |d: &Belge, how: &str| for (i, look) in looks.iter().enumerate() { assert!(draw(d, i, 1.0) == *look, "{kind}, {how}: {i}. sayfanın görüntüsü değişti"); assert_eq!(words(d, i).trim(), format!("Sayfa{i}."), "{kind}, {how}") };
        assert!(images(&new, password) == had, "{kind}: resimlerin baytları değişti");
        good(&d, "açık belge");
        d.motor.kill();
        good(&d, "yeni süreç");
        if kind == "imzalı" { let r = d.signatures("offline").unwrap().v; assert_eq!((r.as_array().unwrap().len(), &r[0]["state"]), (1, &json!("ok")), "{r}"); }

        let file = t.dir.join(format!("{}.pdf", d.id));
        d.save(&file, "kayit.pdf").unwrap();
        let saved = std::fs::read(&file).unwrap();
        assert!(images(&saved, password) == had, "{kind}: kaydedilen dosyada resimler değişti");
        good(&t.open(saved, password), "kayıtlı dosya");
        // Katman kaldırılınca ve geri alınınca da resimler durur.
        d.edit(json!({ "type": "removeOverlay", "tag": "ocr", "pages": (0..N).collect::<Vec<_>>() }).into(), false).unwrap();
        assert!(images(&d.version().bytes, password) == had && draw(&d, N - 1, 1.0) == looks[N - 1] && words(&d, N - 1).trim().is_empty(), "{kind}: katman kaldırılınca");
        d.undo().unwrap();
        d.undo().unwrap();
        assert!(d.version().bytes == old, "{kind}: geri alınınca");
    }
}
