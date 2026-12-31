//! Uygulamanın mantığı: açık belgeler ve arayüzden gelen istekler. Pencerenin hangi kitle ile çizildiğini bilmez.
use crate::araclar::{self, baglam::Baglam};
use crate::belge::{Ac, Belge, Bilet, wants_password};
use crate::dosya::{base, can_open, is_pdf, looks_like_pdf, mark, mark_foreign, resolve, safe_name, uuid, write_atomic};
use crate::guncelle::Guncelle;
use crate::ileti::{Bayt, Deger, Hata, Sonuc, hata, yaz};
use crate::kurtarma::Kurtarma;
use crate::pencere::{Secim, Soru, Tur};
use crate::surec::Ortam;
use crate::tercih::Tercih;
use crate::{dizi, nesne, yazdir};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const PDF: &str = "PDF belgesi";
#[derive(Clone)]
struct Kilitli { name: String, path: Option<PathBuf>, bytes: Bayt, disk: String, recovery: Option<String>, dirty: bool }
pub struct Uygulama {
    pub ort: Arc<Ortam>, pub tercih: Arc<Tercih>, pub kurtarma: Arc<Kurtarma>, pub guncel: Arc<Guncelle>,
    pub acik: Mutex<Vec<Arc<Belge>>>, kilitli: Mutex<HashMap<String, Kilitli>>, aciliyor: Mutex<HashMap<String, Arc<OnceLock<Value>>>>,
    kuyruk: Mutex<Vec<PathBuf>>, hazir: AtomicBool, kapaniyor: AtomicBool, cikiyor: AtomicBool, sertifika: Mutex<Option<(String, Bayt)>>
}
fn show(p: &Path) -> String { p.to_string_lossy().into_owned() }
/// Aynı dosyanın iki yazılışı (büyük-küçük harf) tek dosya sayılır.
fn same(p: &Path) -> String { let s = show(&resolve(p)); if cfg!(target_os = "linux") { s } else { s.to_lowercase() } }
pub fn platform() -> &'static str { if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" } }
/// Komut satırındaki PDF yolları.
pub fn pdf_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> { args.into_iter().filter(|a| !a.starts_with('-') && is_pdf(a)).map(|a| resolve(cwd.join(a))).collect() }

impl Uygulama {
    pub fn new(ort: Arc<Ortam>) -> Arc<Uygulama> {
        let _ = std::fs::create_dir_all(&ort.veri);
        let tercih = Tercih::load(ort.veri.join("tercihler.json"));
        let kurtarma = Arc::new(Kurtarma::new(ort.veri.join("kurtarma")));
        // Kurtarma kopyası bekleyen belge kendiliğinden açılmaz; aynı dosya iki sekmede kalmasın.
        let waiting: Vec<String> = kurtarma.list().into_iter().filter_map(|r| r.path).collect();
        let kuyruk = tercih.session().into_iter().filter(|p| !waiting.contains(p) && Path::new(p).exists()).map(PathBuf::from).collect();
        let app = Arc::new(Uygulama { guncel: Guncelle::new(ort.clone()), ort, tercih, kurtarma, kuyruk: Mutex::new(kuyruk), acik: Mutex::default(), kilitli: Mutex::default(), aciliyor: Mutex::default(), hazir: AtomicBool::new(false), kapaniyor: AtomicBool::new(false), cikiyor: AtomicBool::new(false), sertifika: Mutex::default() });
        app.apply_trust();
        app
    }
    /// Pencere hazır olduktan sonraki arka plan işleri.
    pub fn start(self: &Arc<Self>) {
        let t = self.tercih.clone();
        self.guncel.watch(move || t.on("autoUpdate"));
        if !self.ort.deneme { let o = self.ort.clone(); let g = self.guncel.clone(); std::thread::spawn(move || { sweep(&o); leftovers(&o.veri); g.sweep() }); }
    }
    /// Açık belge var mı.
    pub fn busy(&self) -> bool { !self.acik.lock().unwrap().is_empty() }
    pub fn open_from_system(&self, paths: Vec<PathBuf>) {
        if paths.is_empty() { return }
        if self.hazir.load(SeqCst) { self.ort.pencere.send("open-paths", &json!(paths)) } else { self.kuyruk.lock().unwrap().extend(paths) }
    }
    /// Sayfa yeniden yüklenirse belgeler burada durur; arayüz onları `ready` ile geri alır.
    pub fn reloaded(&self) { self.hazir.store(false, SeqCst) }
    fn docs(&self) -> Vec<Arc<Belge>> { self.acik.lock().unwrap().clone() }
    pub fn need(&self, id: &str) -> Sonuc<Arc<Belge>> { self.acik.lock().unwrap().iter().find(|d| d.id == id).cloned().ok_or_else(|| "Belge artık açık değil.".into()) }
    pub fn taken(&self, p: &Path, except: Option<&Arc<Belge>>) -> bool { let k = same(p); self.docs().iter().any(|d| except.is_none_or(|e| !Arc::ptr_eq(e, d)) && d.path().is_some_and(|q| same(&q) == k)) }

    // --- belge açma ve kapama

    /// Yeni oluşturulmuş belge; kaydedilmemiş sayılır.
    pub fn open_bytes(&self, name: &str, path: Option<PathBuf>, bytes: Bayt, password: &str) -> Sonuc<Value> { Ok(self.open_source(Kilitli { name: name.into(), path, bytes, disk: String::new(), recovery: None, dirty: true }, password, uuid())) }
    fn open_source(&self, s: Kilitli, password: &str, token: String) -> Value {
        let r = Belge::open(&self.ort, Ac { name: s.name.clone(), path: s.path.clone(), bytes: s.bytes.clone(), password: password.into(), dirty: s.recovery.is_some() || s.dirty, disk: s.disk.clone() }, Some(self.kurtarma.clone()));
        match r {
            Ok(d) => {
                self.acik.lock().unwrap().push(d.clone());
                self.kilitli.lock().unwrap().remove(&token);
                if let Some(id) = &s.recovery { let _ = self.kurtarma.remove(id); }
                let page = s.path.as_ref().map_or(0, |p| self.tercih.page_of(&show(p)));
                if let Some(p) = &s.path { self.tercih.opened(&show(p), &s.name); self.tell_recent() }
                json!({ "status": "ok", "doc": d.state(), "page": page })
            }
            Err(e) if wants_password(&e) => {
                let v = json!({ "status": "password", "token": token, "name": s.name, "wrong": !password.is_empty() });
                self.kilitli.lock().unwrap().insert(token, s);
                v
            }
            Err(e) => json!({ "status": "error", "name": s.name, "message": e.message })
        }
    }
    /// Zaten açık belge, kaldığı sayfayla.
    fn shown(&self, d: &Belge) -> Value { json!({ "status": "ok", "doc": d.state(), "page": d.path().map_or(0, |p| self.tercih.page_of(&show(&p))) }) }
    /// Dosya henüz açılırken ikinci kez istenirse aynı belge döner; iki sekme birbirinin kaydını ezemez.
    pub fn open_path(&self, p: &Path) -> Value {
        let k = same(p);
        let slot = self.aciliyor.lock().unwrap().entry(k.clone()).or_default().clone();
        let v = slot.get_or_init(|| self.read_path(p)).clone();
        self.aciliyor.lock().unwrap().remove(&k);
        v
    }
    fn read_path(&self, p: &Path) -> Value {
        let full = resolve(p);
        let (name, k) = (base(&full), same(&full));
        if let Some(d) = self.docs().iter().find(|d| d.path().is_some_and(|q| same(&q) == k)) { return self.shown(d) }
        if !is_pdf(&name) { return json!({ "status": "error", "name": name, "message": "MED-PDF yalnızca PDF dosyalarını açar." }) }
        let disk = mark(&full);
        match std::fs::read(&full) {
            Ok(b) => self.open_source(Kilitli { name, path: Some(full), bytes: Arc::new(b), disk, recovery: None, dirty: false }, "", uuid()),
            Err(e) => json!({ "status": "error", "name": name, "message": Hata::from(e).message })
        }
    }
    fn open_paths(&self, paths: &[PathBuf]) -> Value { std::thread::scope(|s| { let all: Vec<_> = paths.iter().map(|p| s.spawn(move || self.open_path(p))).collect(); all.into_iter().filter_map(|t| t.join().ok()).collect() }) }
    /// Son dosyalar listesi ve açık belgeler değişince tercih dosyası ile arayüz güncellenir.
    fn tell_recent(&self) {
        if !self.kapaniyor.load(SeqCst) { self.tercih.set_session(|| self.docs().iter().filter_map(|d| d.path().map(|p| show(&p))).collect()) }
        self.ort.pencere.send("recent", &self.tercih.recent());
    }
    fn ask(&self, kind: Tur, message: String, detail: String, buttons: &[&str], default: usize) -> usize { self.ort.pencere.ask(&Soru { kind, message, detail, buttons, default, cancel: buttons.len() - 1 }) }
    pub fn may_break_signature(&self) -> bool { self.ask(Tur::Uyari, "Bu belge imzalı. Devam edilsin mi?".into(), "Bu işlem belgedeki imzaları geçersiz kılar. İstersen önce bir kopyasını kaydet.".into(), &["Devam et", "Vazgeç"], 1) == 0 }
    fn save(&self, d: &Arc<Belge>, new: bool, suggested: Option<String>) -> Sonuc<Value> {
        let mut path = if new { None } else { d.path() };
        if path.is_some() && d.touched() {
            match self.ask(Tur::Uyari, format!("“{}” dışarıda değişmiş", d.name()), "Dosya sen açtıktan sonra başka bir program ya da kişi tarafından değiştirildi. Üzerine yazarsan o değişiklikler kaybolur.".into(), &["Farklı kaydet", "Üzerine yaz", "Vazgeç"], 0) { 0 => path = None, 1 => {} _ => return Ok(Value::Null) }
        }
        let path = match path { Some(p) => p, None => {
            let start = suggested.unwrap_or_else(|| d.path().map_or_else(|| safe_name(&d.name()), |p| show(&p)));
            let Some(p) = self.ort.pencere.save(&start, Some((PDF, "pdf"))) else { return Ok(Value::Null) };
            let p = if p.extension().is_some() { p } else { p.with_file_name(format!("{}.pdf", base(&p))) };
            if self.taken(&p, Some(d)) { return hata("Bu dosya başka bir sekmede açık. Farklı bir ad seç.") }
            p
        } };
        let state = d.save(&path, &base(&path))?;
        self.tercih.opened(&show(&path), &base(&path));
        self.tell_recent();
        Ok(state)
    }
    /// Kaydedilmemiş değişiklik için sorar; `false`, vazgeçildi demektir.
    fn settle(&self, d: &Arc<Belge>) -> bool {
        if !d.dirty() { return true }
        match self.ask(Tur::Soru, format!("“{}” kaydedilsin mi?", d.name()), "Kaydetmezsen yaptığın değişiklikler silinir.".into(), &["Kaydet", "Kaydetme", "Vazgeç"], 0) {
            0 => match self.save(d, false, None) { Ok(v) => !v.is_null(), Err(e) => { self.ask(Tur::Uyari, "Kaydedilemedi".into(), e.message, &["Tamam"], 0); false } },
            1 => true, _ => false
        }
    }
    fn drop_doc(&self, d: &Arc<Belge>) { self.acik.lock().unwrap().retain(|x| !Arc::ptr_eq(x, d)); self.tell_recent(); d.close() }
    /// Bütün belgeleri kapatır; `false`, vazgeçildi ya da kapanış zaten sürüyor demektir.
    pub fn close_all(&self) -> bool {
        if self.cikiyor.swap(true, SeqCst) { return false }
        let ok = self.leave();
        self.cikiyor.store(false, SeqCst);
        ok
    }
    fn leave(&self) -> bool {
        if !self.ort.pencere.written() { return false }
        // İmleç hâlâ bir form alanındaysa yazılan son değer de belgeye geçsin.
        self.ort.pencere.blur();
        let all = self.docs();
        for d in &all { d.settled() }
        // Kapanışta son oturum olduğu gibi kalır; vazgeçilirse açık kalanlara göre yenilenir.
        self.kapaniyor.store(true, SeqCst);
        // Önce hepsi sorulur, sonra kapatılır: birinde vazgeçilirse hiçbir sekme kapanmaz.
        let ok = all.iter().all(|d| self.settle(d));
        if ok { std::thread::scope(|s| for d in &all { s.spawn(|| self.drop_doc(d)); }); self.tercih.flush() }
        self.kapaniyor.store(false, SeqCst);
        if !ok { self.tell_recent() }
        ok
    }
    /// Uygulama kapanırken: geçici ek kopyaları silinir.
    pub fn exit(&self) { self.tercih.flush(); for d in self.docs() { d.motor.close() } let _ = std::fs::remove_dir_all(self.attachments()); }
    fn attachments(&self) -> PathBuf { self.ort.gecici.join(format!("med-pdf-{}", std::process::id())) }

    // --- ekler

    fn find_attachment(&self, d: &Belge, key: &str) -> Sonuc<String> {
        let list = if key.starts_with("d:") { d.info()["attachments"].as_array().cloned().unwrap_or_default() } else { d.scan("pageAttachments")? };
        list.iter().find(|a| a["key"] == key).and_then(|a| a["name"].as_str().map(String::from)).ok_or_else(|| "Ek bulunamadı.".into())
    }
    fn open_attachment(&self, id: &str, key: &str) -> Sonuc<Value> {
        let d = self.need(id)?;
        let name = safe_name(&self.find_attachment(&d, key)?);
        let bytes = d.motor.ask("attachment", dizi![key])?.bytes()?;
        if is_pdf(&name) || looks_like_pdf(&bytes) { return Ok(self.open_source(Kilitli { name, path: None, bytes, disk: String::new(), recovery: None, dirty: false }, "", uuid())) }
        if !can_open(&name) {
            self.ask(Tur::Uyari, format!("“{name}” buradan açılamaz"), "Bu dosya türü bilgisayarında kod çalıştırabilir. Gönderene güveniyorsan ek menüsünden kaydedip kendin aç.".into(), &["Tamam"], 0);
            return Ok(Value::Null)
        }
        if self.ask(Tur::Soru, format!("“{name}” başka bir uygulamada açılsın mı?"), "Bu dosya PDF’in içinden geliyor. Yalnızca gönderene güveniyorsan aç.".into(), &["Aç", "Vazgeç"], 1) != 0 { return Ok(Value::Null) }
        let dir = self.attachments().join(uuid());
        std::fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?; }
        let file = dir.join(&name);
        std::fs::write(&file, &*bytes)?;
        mark_foreign(&file);
        if !self.ort.pencere.open_path(&file) { return hata("Bu dosyayı açacak bir uygulama bulunamadı. Eki kaydetmeyi dene.") }
        Ok(Value::Null)
    }
    fn choose(&self, title: &str, filter: Option<(&str, &[&str])>) -> Option<PathBuf> { self.ort.pencere.pick(&Secim { title, filter: filter.map(|(n, l)| (n, l.iter().map(|s| s.to_string()).collect())), ..Default::default() }).into_iter().next() }
    fn choose_file(&self, title: &str) -> Sonuc<Option<Deger>> { let Some(p) = self.choose(title, None) else { return Ok(None) }; Ok(Some(nesne!{ "name": base(&p), "bytes": std::fs::read(&p)? })) }

    // --- güvenilen sertifikalar

    fn apply_trust(&self) { *self.ort.guven.lock().unwrap() = self.tercih.trusted().iter().filter_map(|t| STANDARD.decode(t["der"].as_str()?).ok().map(Arc::new)).collect() }
    fn trusted(&self) -> Value { self.tercih.trusted().iter().map(|t| json!({ "id": t["id"], "name": t["name"], "issuer": t["issuer"], "validTo": t["validTo"] })).collect() }
    fn set_trusted(&self, l: Vec<Value>) -> Value { self.tercih.set_trusted(l); self.apply_trust(); self.trusted() }
    fn add_trusted(&self) -> Sonuc<Value> {
        let Some(p) = self.choose("Güvenilecek sertifikayı seç", Some(("Sertifika (CER, CRT, PEM)", &["cer", "crt", "pem", "der"]))) else { return Ok(self.trusted()) };
        let c = self.ort.signer("certificate", dizi![std::fs::read(p)?], Duration::from_secs(30))?;
        let s = |k: &str| c.get(k).str().to_string();
        let detail = format!("Bu sertifikayla ya da onun verdiği sertifikalarla atılan imzalar bundan sonra tanınan kurum olarak görünür.\n\nVeren: {}\nParmak izi (SHA-256): {}\n\nParmak izini sertifika sahibinden ayrı bir yolla doğrula.", s("issuer"), s("id"));
        if self.ask(Tur::Uyari, format!("“{}” sertifikasına güvenilsin mi?", s("name")), detail, &["Güven", "Vazgeç"], 1) != 0 { return Ok(self.trusted()) }
        let mut l = self.tercih.trusted();
        l.retain(|t| t["id"] != c.v["id"]);
        l.push(json!({ "id": c.v["id"], "name": c.v["name"], "issuer": c.v["issuer"], "validTo": c.v["validTo"], "der": STANDARD.encode(&*c.get("der").bytes()?) }));
        Ok(self.set_trusted(l))
    }

    /// Belgeyi değiştiren isteklerin sırası geldikleri anda alınır.
    pub fn ticket(&self, channel: &str, args: &Value) -> Option<Bilet> {
        if !matches!(channel, "doc:edit" | "doc:undo" | "doc:redo") { return None }
        Some(self.need(args[0].as_str()?).ok()?.sira.ticket())
    }
    /// Arayüzden gelen istek. Uzun sürebilir; pencerenin iş parçacığında çağrılmaz.
    pub fn call(&self, channel: &str, a: &Deger) -> Sonuc<Deger> {
        let s = |i: usize| a.v[i].as_str().map(String::from).ok_or_else(|| Hata::from("Geçersiz işlem."));
        let doc = || self.need(&s(0)?);
        // Belge sürecine olduğu gibi iletilen okumalar.
        let read = |op: &str, n: usize| -> Sonuc<Deger> { doc()?.motor.ask(op, (1..=n).map(|i| a.at(i)).collect::<Vec<_>>().into()) };
        let p = &self.ort.pencere;
        Ok(match channel {
            "ready" => {
                self.hazir.store(true, SeqCst);
                let paths = std::mem::take(&mut *self.kuyruk.lock().unwrap());
                let docs = self.docs();
                json!({ "version": self.ort.surum, "platform": platform(), "docs": docs.iter().map(|d| self.shown(d)).collect::<Vec<_>>(), "paths": paths, "settings": self.tercih.settings(), "recent": self.tercih.recent(),
                    "recovery": self.kurtarma.list().iter().filter(|r| !docs.iter().any(|d| d.id == r.id)).collect::<Vec<_>>(), "update": self.guncel.state() }).into()
            }
            "open:dialog" => self.open_paths(&p.pick(&Secim { many: true, filter: Some((PDF, vec!["pdf".into()])), ..Default::default() })).into(),
            "open:paths" => self.open_paths(&a.at(0).to::<Vec<PathBuf>>()?).into(),
            "open:password" => { let t = s(0)?; let k = self.kilitli.lock().unwrap().get(&t).cloned().ok_or("Dosyayı yeniden açman gerekiyor.")?; self.open_source(k, &s(1)?, t).into() }
            "open:cancel" => { self.kilitli.lock().unwrap().remove(&s(0)?); Deger::default() }
            "recovery:open" => {
                let id = s(0)?;
                let r = self.kurtarma.list().into_iter().find(|r| r.id == id).ok_or("Kurtarma kopyası bulunamadı.")?;
                self.open_source(Kilitli { name: r.name, path: r.path.map(PathBuf::from), bytes: Arc::new(self.kurtarma.read(&id)?), disk: String::new(), recovery: Some(id), dirty: true }, "", uuid()).into()
            }
            "recovery:discard" => { self.kurtarma.remove(&s(0)?)?; Deger::default() }
            "doc:close" => { let d = doc()?; let ok = self.settle(&d); if ok { self.drop_doc(&d) } ok.into() }
            "doc:save" => self.save(&doc()?, a.v[1] == true, None)?.into(),
            "doc:saveSigned" => { let d = doc()?; let from = d.path().map_or_else(|| safe_name(&d.name()), |p| show(&p)); let stem = if is_pdf(&from) { &from[..from.len() - 4] } else { &from }; self.save(&d, true, Some(format!("{stem}-imzali.pdf")))?.into() }
            "doc:undo" => doc()?.undo()?.into(),
            "doc:redo" => doc()?.redo()?.into(),
            "doc:properties" => { let d = doc()?; d.motor.ask("properties", dizi![])?.with("size", d.size()) }
            "doc:page" => { if let (Some(p), Some(n)) = (doc().ok().and_then(|d| d.path()), a.v[1].as_u64()) { self.tercih.set_page(&show(&p), n) } Deger::default() }
            "settings:set" => { let v = self.tercih.set(&a.v[0]); self.tell_recent(); v.into() }
            "recent:clear" => { self.tercih.clear_recent(); self.tell_recent(); Deger::default() }
            "window:fullScreen" => { if !self.ort.deneme { p.full_screen(a.v[0] == true) } Deger::default() }
            "window:quit" => { p.close(); Deger::default() }
            "window:theme" => { let light = a.v[0] == "light"; p.theme(light); std::fs::write(self.ort.veri.join("tema.txt"), if light { "light" } else { "dark" })?; Deger::default() }
            "doc:print" => { let d = doc()?; if !yazdir::with_preview(&self.ort, &d, None)? { p.print(&d)? } Deger::default() }
            "doc:render" => doc()?.motor.ask("render", dizi![a.at(1), a.at(2), false, a.v[3] == true, false, true])?,
            "doc:text" => read("text", 1)?, "doc:marks" => read("marks", 1)?, "doc:links" => read("links", 1)?, "doc:editPage" => read("editPage", 1)?, "doc:reading" => read("reading", 1)?, "doc:lineAt" => read("lineAt", 3)?,
            "doc:search" => json!(doc()?.search(&s(1)?, &a.at(2))?).into(),
            "doc:notes" => json!(doc()?.scan("notes")?).into(),
            "doc:pageAttachments" => json!(doc()?.scan("pageAttachments")?).into(),
            "doc:edit" => self.edit(&doc()?, a.at(1))?,
            "doc:insert" => {
                let d = doc()?;
                let Some(p) = self.choose("Eklenecek PDF’i seç", Some((PDF, &["pdf"]))) else { return Ok(Deger::default()) };
                let b = self.ort.work("loosen", dizi![std::fs::read(p)?])?;
                d.edit(nesne!{ "type": "insert", "bytes": b, "at": a.at(1) }, false).map_err(|e| if wants_password(&e) { "Parolalı bir PDF doğrudan eklenemez.".into() } else { e })?.into()
            }
            "attachment:add" => { let d = doc()?; match self.choose_file("PDF’e eklenecek dosyayı seç")? { Some(f) => d.edit(f.with("type", "attach"), false)?.into(), None => Deger::default() } }
            "attachment:open" => self.open_attachment(&s(0)?, &s(1)?)?.into(),
            "attachment:save" => {
                let (d, key) = (doc()?, s(1)?);
                let name = safe_name(&self.find_attachment(&d, &key)?);
                let Some(p) = p.save(&name, None) else { return Ok(false.into()) };
                write_atomic(&p, &*d.motor.ask("attachment", dizi![key])?.bytes()?)?;
                mark_foreign(&p);
                true.into()
            }
            "tool:run" => { let d = match a.v[1].as_str() { Some(id) => Some(self.need(id)?), None => None }; araclar::run(&s(0)?, &Baglam::new(self, d, &a.v[2])?)?.unwrap_or(Value::Null).into() }
            "tool:cancel" => { self.ort.cancel(); Deger::default() }
            "tool:files" => json!(p.pick(&Secim { many: a.v[1] == true, filter: Some(("Uygun dosyalar", a.at(0).to()?)), ..Default::default() })).into(),
            "doc:media" => { let d = doc()?; if d.encrypted() { return hata("Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.") } self.ort.work("media", dizi![d.version().bytes, if a.v[1].is_null() { json!(-1) } else { a.v[1].clone() }])? }
            // Şifreli belgede katman ve ölçek okunmaz; boş döner.
            "doc:drawing" => { let d = doc()?; if d.encrypted() { json!({ "layers": [], "pages": [] }).into() } else { self.ort.work("drawing", dizi![d.version().bytes])? } }
            "link:open" => {
                let u = s(0)?;
                let low = u.to_ascii_lowercase();
                if !["http:", "https:", "mailto:"].iter().any(|k| low.starts_with(k)) { return hata("Bu bağlantı türü güvenlik nedeniyle açılmaz.") }
                // Yön değiştiren karakterler ve uzun adres, gidilen siteyi gizleyebilir.
                let clean: String = u.chars().filter(|c| !matches!(c, '\0'..='\x1f' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')).collect();
                let mut shown: String = clean.chars().take(500).collect();
                if shown.len() < clean.len() { shown += "…" }
                if let Some(h) = url::Url::parse(&u).ok().and_then(|a| a.host_str().map(String::from)) { shown = format!("{shown}\n\nSite: {h}") }
                if self.ask(Tur::Soru, "Bu adres tarayıcıda açılsın mı?".into(), shown, &["Aç", "Vazgeç"], 1) == 0 { p.open_url(&u); }
                Deger::default()
            }
            // PIN ve parolalar yalnızca imza sürecine iletilir; saklanmaz ve günlüğe yazılmaz.
            "sign:cards" => self.ort.cards()?.into(),
            "sign:pickFile" => {
                let Some(p) = self.choose("Sertifika dosyasını seç", Some(("Sertifika (PFX, P12)", &["pfx", "p12"]))) else { return Ok(Deger::default()) };
                let t = uuid();
                *self.sertifika.lock().unwrap() = Some((t.clone(), Arc::new(std::fs::read(&p)?)));
                json!({ "token": t, "name": base(&p) }).into()
            }
            "sign:fileInfo" => self.ort.signer("fileInfo", dizi![self.certificate(&s(0)?)?, s(1)?], Duration::from_secs(30))?,
            "doc:signatures" => { let m = s(1)?; if !["offline", "auto", "force"].contains(&&m[..]) { return hata("Geçersiz işlem.") } doc()?.signatures(&m)? }
            "doc:sign" => {
                let r = a.at(1);
                let file = if r.v["source"]["kind"] == "file" { Some(self.certificate(r.v["source"]["token"].as_str().unwrap_or(""))?) } else { None };
                let (state, long) = doc()?.sign(&r, file)?;
                self.sertifika.lock().unwrap().take();
                json!({ "state": state, "longTerm": long }).into()
            }
            "trust:list" => self.trusted().into(),
            "trust:remove" => { let id = s(0)?; let mut l = self.tercih.trusted(); l.retain(|t| t["id"] != id); self.set_trusted(l).into() }
            "trust:add" => self.add_trusted()?.into(),
            "update:check" => self.guncel.check().into(),
            "update:page" => self.guncel.page().into(),
            "update:install" => { if !self.guncel.prepared()? || !self.close_all() || !self.guncel.install(false)? { return Ok(false.into()) } p.quit(); true.into() }
            _ => return hata("Geçersiz işlem.")
        })
    }
    fn certificate(&self, token: &str) -> Sonuc<Bayt> { self.sertifika.lock().unwrap().as_ref().filter(|c| c.0 == token).map(|c| c.1.clone()).ok_or_else(|| "Sertifika dosyasını yeniden seç.".into()) }
    fn edit(&self, d: &Arc<Belge>, e: Deger) -> Sonuc<Deger> {
        let kind = e.get("type").str().to_string();
        if !["rotate", "delete", "move", "detach", "stamp", "notes", "reply", "noteText", "noteMove", "noteDelete", "erase", "attachNote", "field", "bookmark", "block", "addText"].contains(&&kind[..]) { return hata("Geçersiz işlem.") }
        let author = || yaz(&self.tercih.settings()["author"]);
        Ok(match &kind[..] {
            "notes" | "reply" => d.edit(e.with("author", author()), false)?,
            "attachNote" => match self.choose_file("Sayfaya iliştirilecek dosyayı seç")? { Some(f) => d.edit(e.with("file", f).with("author", author()), false)?, None => Value::Null },
            _ => d.edit(e, false)?
        }.into())
    }
}
/// Önceki çalışmalardan kalan geçici kopyalar: kapanmış süreçlerin ekleri ve bir günü geçen e-posta kopyaları.
/// 0.21.6 ve öncesinin tarayıcı ara belleği ile inmiş kurulum dosyaları. Eski seçimler yeni pencereye geçmeden dokunulmaz.
fn leftovers(veri: &Path) {
    if !veri.join(crate::eski::GECTI).exists() { return }
    for n in ["Cache", "Code Cache", "GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache"] { let _ = std::fs::remove_dir_all(veri.join(n)); }
    let home = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let cache = if cfg!(windows) { home("LOCALAPPDATA") } else if cfg!(target_os = "macos") { home("HOME").map(|h| h.join("Library/Caches")) } else { home("XDG_CACHE_HOME").or_else(|| home("HOME").map(|h| h.join(".cache"))) };
    if let Some(c) = cache { let _ = std::fs::remove_dir_all(c.join("med-pdf-updater")); }
}
fn sweep(o: &Ortam) {
    let list = |d: &Path| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let mut s = sysinfo::System::new();
    s.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    for p in list(&o.gecici) {
        let Some(pid) = base(&p).strip_prefix("med-pdf-").and_then(|n| n.parse::<u32>().ok()) else { continue };
        if s.process(sysinfo::Pid::from_u32(pid)).is_none() { let _ = std::fs::remove_dir_all(p); }
    }
    let old = |p: &Path| p.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e.as_secs() > 86_400));
    for p in list(&o.gecici.join("medpdf-eposta")) { if old(&p) { let _ = std::fs::remove_dir_all(p); } }
    // Yarıda kalan çevirilerin kopyaları; belgenin yazısını taşıyabilirler.
    const LEFT: [&str; 6] = ["medpdf-ofis-", "medpdf-web-", "medpdf-yazi-", "medpdf-md-", "medpdf-tarama-", "med-pdf-gecis-"];
    for p in list(&o.gecici) { if LEFT.iter().any(|l| base(&p).starts_with(l)) && old(&p) { let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }; } }
    // Linux'ta geçici klasör uygulamanın kendisinindir, sistem boşaltmaz.
    if cfg!(target_os = "linux") {
        for p in list(&o.gecici) { if base(&p) != "medpdf-eposta" && old(&p) { let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }; } }
    }
}
