//! Açık bir belge. En güncel baytlar burada durur; motor süreci her an bunlardan yeniden kurulabilir.
use crate::dosya::{mark, uuid, write_atomic};
use crate::ileti::{Bayt, Deger, Hata, Sonuc, hata};
use crate::kurtarma::{Kayit, Kurtarma};
use crate::surec::{Motor, Ortam, Surum};
use crate::dizi;
use serde::Deserialize;
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

const UNDO_STEPS: usize = 20;
const UNDO_BYTES: usize = 300 << 20;
const SEAM: usize = 1024;
pub const MAX_HITS: usize = 2000;

/// Geliş sırasını koruyan kilit: art arda gelen iki değişiklik hangi iş parçacığına düşerse düşsün sırayla yapılır.
#[derive(Default)]
pub struct Sira { ic: Mutex<(u64, u64, BTreeSet<u64>)>, cv: Condvar }
pub struct Bilet { sira: Arc<Sira>, n: u64 }
impl Sira {
    pub fn ticket(self: &Arc<Sira>) -> Bilet { let mut i = self.ic.lock().unwrap(); i.0 += 1; Bilet { sira: self.clone(), n: i.0 - 1 } }
}
impl Bilet { fn wait(&self) { let mut i = self.sira.ic.lock().unwrap(); while i.1 != self.n { i = self.sira.cv.wait(i).unwrap() } } }
impl Drop for Bilet {
    fn drop(&mut self) {
        let mut i = self.sira.ic.lock().unwrap_or_else(|e| e.into_inner());
        i.2.insert(self.n);
        loop { let n = i.1; if !i.2.remove(&n) { break } i.1 += 1 }
        self.sira.cv.notify_all();
    }
}
thread_local! { static BILET: RefCell<Option<Bilet>> = const { RefCell::new(None) }; }
/// İletinin geldiği anda alınan sıra; `f` içindeki ilk değişiklik onu kullanır.
pub fn with_ticket<T>(b: Option<Bilet>, f: impl FnOnce() -> T) -> T { BILET.set(b); let r = f(); BILET.set(None); r }

struct Ic { name: String, path: Option<PathBuf>, undo: Vec<Surum>, redo: Vec<Surum>, info: Value, revision: u64, dirty: bool, disk: String, evidence: Deger }
pub struct Belge { pub id: String, pub motor: Arc<Motor>, pub sira: Arc<Sira>, ort: Arc<Ortam>, kurtarma: Option<Arc<Kurtarma>>, ic: Mutex<Ic> }
#[derive(Clone, Copy, Deserialize)]
pub struct Boy { pub width: f64, pub height: f64 }
#[derive(Default)]
pub struct Ac { pub name: String, pub path: Option<PathBuf>, pub bytes: Bayt, pub password: String, pub dirty: bool, pub disk: String }

fn assemble(before: &Bayt, r: &Deger) -> Sonuc<Bayt> {
    if !r.get("bytes").is_null() { return r.get("bytes").bytes() }
    let (base, seam, tail) = (r.get("base").to::<usize>()?, r.get("seam").bytes()?, r.get("tail").bytes()?);
    if before.get(base.saturating_sub(SEAM)..base) != Some(&seam[..]) { return hata("Değişiklik belgenin bu sürümüne uymuyor; belge değiştirilmedi.") }
    let mut out = Vec::with_capacity(base + tail.len());
    out.extend_from_slice(&before[..base]);
    out.extend_from_slice(&tail);
    Ok(Arc::new(out))
}
impl Belge {
    /// `kurtarma` yoksa diske kopya yazılmaz (toplu işlem).
    pub fn open(ort: &Arc<Ortam>, o: Ac, kurtarma: Option<Arc<Kurtarma>>) -> Sonuc<Arc<Belge>> {
        let motor = Motor::new(ort.clone(), Surum { bytes: o.bytes, password: o.password });
        let info = motor.ask("info", dizi![]).inspect_err(|_| motor.close())?.v;
        let d = Belge { id: uuid(), motor, sira: Arc::default(), ort: ort.clone(), kurtarma, ic: Mutex::new(Ic { name: o.name, disk: if o.path.is_some() { o.disk } else { String::new() }, path: o.path, undo: vec![], redo: vec![], info, revision: 0, dirty: o.dirty, evidence: json!({ "certs": [], "ocsps": [], "crls": [] }).into() }) };
        if o.dirty { d.write_recovery() }
        Ok(Arc::new(d))
    }
    fn i(&self) -> std::sync::MutexGuard<'_, Ic> { self.ic.lock().unwrap() }
    pub fn dirty(&self) -> bool { self.i().dirty }
    pub fn size(&self) -> usize { self.version().bytes.len() }
    pub fn name(&self) -> String { self.i().name.clone() }
    pub fn path(&self) -> Option<PathBuf> { self.i().path.clone() }
    pub fn info(&self) -> Value { self.i().info.clone() }
    pub fn pages(&self) -> Vec<Boy> { Vec::deserialize(&self.i().info["pages"]).unwrap_or_default() }
    pub fn page_count(&self) -> usize { self.i().info["pages"].as_array().map_or(0, Vec::len) }
    pub fn signed(&self) -> u64 { self.i().info["signatures"].as_u64().unwrap_or(0) }
    pub fn encrypted(&self) -> bool { self.i().info["encrypted"] == true }
    pub fn version(&self) -> Surum { self.motor.surum.lock().unwrap().clone() }
    fn set(&self, v: Surum) { *self.motor.surum.lock().unwrap() = v }
    pub fn state(&self) -> Value {
        let i = self.i();
        json!({ "id": self.id, "name": i.name, "path": i.path, "dirty": i.dirty, "canUndo": !i.undo.is_empty(), "canRedo": !i.redo.is_empty(), "revision": i.revision, "info": i.info })
    }
    /// Düzenleme ve kayıt sırayla çalışır; aynı anda iki değişiklik birbirini ezemez.
    fn exclusive<T>(&self, f: impl FnOnce() -> Sonuc<T>) -> Sonuc<T> {
        let b = BILET.take().filter(|b| Arc::ptr_eq(&b.sira, &self.sira)).unwrap_or_else(|| self.sira.ticket());
        b.wait();
        f()
    }
    fn done(&self, before: Surum) -> Sonuc<Value> {
        {
            let mut i = self.i();
            i.redo.clear();
            Self::remember(&mut i, before);
        }
        self.changed()
    }
    fn remember(i: &mut Ic, before: Surum) {
        i.undo.push(before);
        let mut total: usize = i.undo.iter().map(|b| b.bytes.len()).sum();
        while i.undo.len() > 1 && (i.undo.len() > UNDO_STEPS || total > UNDO_BYTES) { total -= i.undo.remove(0).bytes.len() }
    }
    fn changed(&self) -> Sonuc<Value> {
        { let mut i = self.i(); i.dirty = true; i.revision += 1 }
        self.write_recovery();
        Ok(self.state())
    }
    fn write_recovery(&self) {
        let Some(k) = &self.kurtarma else { return };
        let r = { let i = self.i(); Kayit { id: self.id.clone(), name: i.name.clone(), path: i.path.as_ref().map(|p| p.to_string_lossy().into()), saved_at: chrono::Utc::now().timestamp_millis() } };
        // Kurtarma kopyası yazılamasa bile (disk dolu gibi) düzenleme geçerlidir.
        if let Err(e) = k.write(&r, &self.version().bytes) { eprintln!("Kurtarma kopyası yazılamadı: {}", e.message) }
    }
    /// Belgeyi bütünüyle yeni baytlarla değiştirir; geri alınabilir.
    pub fn replace(&self, make: impl FnOnce() -> Sonuc<Surum>) -> Sonuc<Value> {
        self.exclusive(|| { let before = self.version(); self.go_to(make()?)?; self.done(before) })
    }
    /// `full`: silinen içerik ara sürümlerde de kalmaz; imzalı belgede imzaları bozar.
    pub fn edit(&self, e: Deger, full: bool) -> Sonuc<Value> {
        self.exclusive(|| {
            let before = self.version();
            let r = self.motor.apply(dizi![e, full]).and_then(|r| Ok((assemble(&before.bytes, &r)?, r.get("info").v)));
            // Yarım kalmış değişiklik motorda kalmasın.
            let (bytes, info) = r.inspect_err(|_| self.motor.kill())?;
            self.set(Surum { bytes, password: before.password.clone() });
            self.i().info = info;
            self.done(before)
        })
    }
    fn go_to(&self, v: Surum) -> Sonuc<()> {
        let before = self.version();
        self.set(v.clone());
        match self.motor.ask("open", dizi![v.bytes, v.password]).and_then(|_| self.motor.ask("info", dizi![])) {
            Ok(i) => { self.i().info = i.v; Ok(()) }
            Err(e) => { self.set(before); self.motor.kill(); Err(e) }
        }
    }
    pub fn undo(&self) -> Sonuc<Value> {
        self.exclusive(|| {
            let Some(prev) = self.i().undo.last().cloned() else { return Ok(self.state()) };
            let now = self.version();
            self.go_to(prev)?;
            { let mut i = self.i(); i.undo.pop(); i.redo.push(now) }
            self.changed()
        })
    }
    pub fn redo(&self) -> Sonuc<Value> {
        self.exclusive(|| {
            let Some(next) = self.i().redo.last().cloned() else { return Ok(self.state()) };
            let now = self.version();
            self.go_to(next)?;
            { let mut i = self.i(); i.redo.pop(); Self::remember(&mut i, now) }
            self.changed()
        })
    }
    pub fn sign(&self, r: &Deger, file: Option<Bayt>) -> Sonuc<(Value, bool)> {
        self.exclusive(|| {
            if self.encrypted() { return hata("Parolalı belgeler henüz imzalanamıyor. Belgenin parolasız bir kopyasını imzala.") }
            let before = self.version();
            let full = || self.motor.ask("save", dizi![false])?.bytes();
            let run = |pdf: Bayt| self.ort.signer("sign", dizi![pdf, r.clone(), file.clone().map_or(Value::Null.into(), Deger::from)], Duration::from_secs(120));
            // Silinmiş içerik imzalı dosyada kalmasın: henüz imzası olmayan değişmiş belge önce tam kaydedilir.
            let (signatures, pages) = (self.signed(), self.page_count());
            let done = match run(if signatures == 0 && self.dirty() { full()? } else { before.bytes.clone() }) {
                Err(e) if e.message == "REBUILD" => if signatures > 0 { return hata("Bu belgenin yapısı hasarlı; eski imzaları bozmadan yeni imza eklenemiyor.") } else { run(full()?)? },
                r => r?
            };
            let signed = done.get("pdf").bytes()?;
            self.set(Surum { bytes: signed.clone(), password: before.password.clone() });
            let check = || -> Sonuc<Value> {
                self.motor.ask("open", dizi![signed.clone(), &before.password[..]])?;
                let info = self.motor.ask("info", dizi![])?.v;
                let reports = self.report(&signed, self.motor.ask("signatures", dizi![])?, "offline")?;
                let l = reports.v.as_array().map_or(&[][..], |a| a);
                if info["pages"].as_array().map_or(0, Vec::len) != pages || l.len() as u64 != signatures + 1 || !l.iter().any(|x| x["state"] == "ok" && (x["later"] == "none" || x["later"] == "validation")) { return hata("Atılan imza doğrulanamadı; belge değiştirilmedi.") }
                Ok(info)
            };
            match check() { Ok(info) => self.i().info = info, Err(e) => { self.set(before); self.motor.kill(); return Err(e) } }
            Ok((self.done(before)?, done.get("longTerm").v == true))
        })
    }
    /// Alınan iptal bilgisi oturum boyunca saklanır; her düzenlemede kuruma yeniden sorulmaz.
    fn report(&self, pdf: &Bayt, raw: Deger, mode: &str) -> Sonuc<Deger> {
        if raw.v.as_array().is_none_or(Vec::is_empty) { return Ok(json!([]).into()) }
        let evidence = self.i().evidence.clone();
        let trust: Vec<Deger> = self.ort.guven.lock().unwrap().iter().map(|b| b.clone().into()).collect();
        let r = self.ort.signer("verify", dizi![pdf.clone(), raw, mode, evidence, trust], Duration::from_secs(120))?;
        if mode != "offline" { self.i().evidence = r.get("evidence") }
        Ok(r.get("reports"))
    }
    /// Ağ yanıtı beklenirken düzenleme ve kayıt durmasın diye denetim sıranın dışında yapılır.
    pub fn signatures(&self, mode: &str) -> Sonuc<Deger> {
        let (pdf, raw) = self.exclusive(|| Ok((self.version().bytes, self.motor.ask("signatures", dizi![])?)))?;
        self.report(&pdf, raw, mode)
    }
    /// Uygulama dışına verilecek baytlar: silinmiş içerik ara sürümlerde kalmaz. İmzalı belgede özgün baytlar korunur.
    fn outgoing(&self) -> Sonuc<Bayt> { if self.dirty() && self.signed() == 0 { self.motor.ask("save", dizi![false])?.bytes() } else { Ok(self.version().bytes) } }
    pub fn copy(&self) -> Sonuc<Bayt> { self.exclusive(|| self.outgoing()) }
    /// Dosyanın diskteki hâli, açıldığından ya da son kayıttan beri başka biri tarafından değiştirildi mi.
    pub fn touched(&self) -> bool {
        let i = self.i();
        let Some(p) = &i.path else { return false };
        let now = mark(p);
        !i.disk.is_empty() && !now.is_empty() && now != i.disk
    }
    pub fn save(&self, path: &Path, name: &str) -> Sonuc<Value> {
        self.exclusive(|| {
            // İmzalı belgede özgün baytlar korunur. Diğerlerinde tam kayıt, silinen içeriği dosyadan atar.
            let out = self.outgoing()?;
            let pages: usize = self.motor.get("verify", dizi![out.clone(), self.version().password])?;
            if pages != self.page_count() { return hata("Kayıt doğrulanamadı; özgün dosyaya dokunulmadı.") }
            write_atomic(path, &out)?;
            { let mut i = self.i(); i.disk = mark(path); i.path = Some(path.into()); i.name = name.into(); i.dirty = false }
            if let Some(k) = &self.kurtarma { k.remove(&self.id)? }
            Ok(self.state())
        })
    }
    /// Bütün sayfaları parça parça tarar; arada belge değişirse durur.
    pub fn scan(&self, op: &str) -> Sonuc<Vec<Value>> { self.chunks(op, usize::MAX, |i, _| dizi![i, 25usize]) }
    pub fn search(&self, q: &str, o: &Deger) -> Sonuc<Vec<Value>> { self.chunks("search", MAX_HITS, |i, n| dizi![q, o.clone(), MAX_HITS - n, i, 25usize]) }
    fn chunks(&self, op: &str, max: usize, args: impl Fn(usize, usize) -> Deger) -> Sonuc<Vec<Value>> {
        let mut all = vec![];
        let rev = self.i().revision;
        for i in (0..).step_by(25) {
            if i >= self.page_count() || all.len() >= max || rev != self.i().revision { break }
            if let Value::Array(l) = self.motor.ask(op, args(i, all.len()))?.v { all.extend(l) }
        }
        Ok(all)
    }
    /// Sıradaki değişikliklerin bitmesini bekler.
    pub fn settled(&self) { let _ = self.exclusive(|| Ok(())); }
    pub fn close(&self) {
        self.motor.close();
        let _ = self.exclusive(|| Ok(()));
        if let Some(k) = &self.kurtarma { let _ = k.remove(&self.id); }
    }
}
/// Şifre istenen belgenin hatası mı.
pub fn wants_password(e: &Hata) -> bool { e.code == "PASSWORD" }
