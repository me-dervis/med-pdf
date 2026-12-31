//! Motor süreçleri: belge motoru, iş süreci ve imza süreci. Biri çökerse uygulama ve öteki belgeler etkilenmez.
use crate::ileti::{Bayt, Deger, Hata, Sonuc, hata, read, write};
use crate::pencere::Pencere;
use crate::{dizi, nesne};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::BufReader;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

const EXIT_MEMORY: i32 = 71;
/// İş süreci bellek yetmediği için kapandı.
pub const NO_MEMORY: &str = "Bellek yetmedi, belgen değişmedi. Diğer programları kapatıp yeniden dene.";
const TIMEOUT: Duration = Duration::from_secs(60);
/// Bu süre boyunca kullanılmayan belgenin süreci bırakılır; belge burada durduğu için ilk istekte yeniden açılır.
const IDLE: Duration = Duration::from_secs(300);
/// Son kullanılan belge değilse.
const IDLE_BACK: Duration = Duration::from_secs(30);
/// Uzun tarama sürerken.
const IDLE_SCAN: Duration = Duration::from_secs(5);

/// Pencere açmayan komut.
pub fn command(exe: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(exe);
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    c
}
pub enum Olay { Ileti(Deger), Cikis(i32) }
pub struct Surec { child: Mutex<Child>, tx: Mutex<Option<Sender<Deger>>>, pub pid: u32 }
impl Surec {
    /// `low`: bilgisayar kullanılabilir kalsın diye düşük öncelikle çalışır.
    pub fn start(exe: &std::path::Path, args: &[&std::ffi::OsStr], low: bool, mut on: impl FnMut(Olay) + Send + 'static) -> std::io::Result<Arc<Surec>> {
        let mut c = command(exe);
        #[cfg(windows)]
        if low { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000 | 0x4000); }
        let mut child = c.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn()?;
        #[cfg(unix)]
        if low { unsafe { libc::setpriority(libc::PRIO_PROCESS, child.id() as _, 10); } }
        #[cfg(not(any(windows, unix)))]
        let _ = low;
        let (mut stdin, stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
        let (tx, rx) = channel::<Deger>();
        let s = Arc::new(Surec { pid: child.id(), child: Mutex::new(child), tx: Mutex::new(Some(tx)) });
        std::thread::spawn(move || for d in rx { if write(&mut stdin, &d).is_err() { break } });
        let me = s.clone();
        std::thread::spawn(move || {
            let mut r = BufReader::with_capacity(1 << 16, stdout);
            while let Ok(d) = read(&mut r) { on(Olay::Ileti(d)) }
            drop(r);
            me.tx.lock().unwrap().take();
            let code = loop {
                // `kill` da bu kilidi ister; beklerken elde tutulmaz.
                if let Ok(Some(s)) = me.child.lock().unwrap().try_wait() { break s.code().unwrap_or(-1) }
                std::thread::sleep(Duration::from_millis(5));
            };
            on(Olay::Cikis(code));
        });
        Ok(s)
    }
    pub fn send(&self, d: Deger) { if let Some(t) = &*self.tx.lock().unwrap() { let _ = t.send(d); } }
    pub fn kill(&self) { self.tx.lock().unwrap().take(); let _ = self.child.lock().unwrap().kill(); }
}

type Durdur = Arc<dyn Fn() + Send + Sync>;
/// Çekirdeğin her yerinde kullanılan yollar ve pencere.
pub struct Ortam {
    pub motor: PathBuf, pub lib: PathBuf,
    /// Kullanıcı verileri ve geçici dosyalar.
    pub veri: PathBuf, pub gecici: PathBuf,
    /// Uygulamayla gelen ek dosyalar (yazdırma yardımcısı gibi).
    pub kaynak: PathBuf,
    pub surum: String, pub deneme: bool, pub pencere: Arc<dyn Pencere>,
    /// Kullanıcının tanıttığı sertifikalar (DER); her imza denetimine eklenir.
    pub guven: Mutex<Vec<Bayt>>,
    pub isler: Mutex<BTreeMap<u64, Durdur>>, pub sayac: AtomicU64,
    /// Süren uzun taramalar ve son kullanılan belge motoru; boş duran süreçlerin ne kadar bekleyeceğini belirler.
    tarama: AtomicUsize, son: AtomicU64
}
/// “Durdur” düğmesinin kaydı; bırakılınca silinir.
pub struct Kayit<'a>(&'a Ortam, u64);
impl Drop for Kayit<'_> { fn drop(&mut self) { self.0.isler.lock().unwrap().remove(&self.1); } }
/// Yaşadığı sürece boş duran belge süreçleri çabuk bırakılır.
pub struct Tasarruf<'a>(&'a Ortam);
impl Drop for Tasarruf<'_> { fn drop(&mut self) { self.0.tarama.fetch_sub(1, Ordering::SeqCst); } }
pub fn durduruldu() -> Hata { Hata { code: "DURDU", message: "İşlem durduruldu.".into() } }

impl Ortam {
    pub fn new(motor: PathBuf, lib: PathBuf, veri: PathBuf, gecici: PathBuf, kaynak: PathBuf, surum: &str, deneme: bool, pencere: Arc<dyn Pencere>) -> Arc<Ortam> {
        Arc::new(Ortam { motor, lib, veri, gecici, kaynak, surum: surum.into(), deneme, pencere, guven: Mutex::default(), isler: Mutex::default(), sayac: AtomicU64::new(1), tarama: AtomicUsize::new(0), son: AtomicU64::new(0) })
    }
    pub fn thrift(&self) -> Tasarruf<'_> { self.tarama.fetch_add(1, Ordering::SeqCst); Tasarruf(self) }
    fn patience(&self, motor: u64) -> Duration { if self.tarama.load(Ordering::SeqCst) > 0 { IDLE_SCAN } else if self.son.load(Ordering::Relaxed) == motor { IDLE } else { IDLE_BACK } }
    pub fn tell(&self, text: &str, percent: f64) { self.pencere.send("tool:progress", &json!({ "text": text, "percent": percent })) }
    pub fn cancel(&self) { let all: Vec<_> = self.isler.lock().unwrap().values().cloned().collect(); all.iter().for_each(|f| f()) }
    pub fn stoppable(&self, f: impl Fn() + Send + Sync + 'static) -> Kayit<'_> { let n = self.sayac.fetch_add(1, Ordering::Relaxed); self.isler.lock().unwrap().insert(n, Arc::new(f)); Kayit(self, n) }

    /// Uzun işi ayrı bir süreçte yapar. Süreç çökerse yalnızca o iş başarısız olur.
    pub fn work(&self, op: &str, args: Deger) -> Sonuc<Deger> {
        let h = Yardimci::start(self, false)?;
        let stopped = Arc::new(AtomicBool::new(false));
        let _k = { let (s, p) = (stopped.clone(), h.surec.clone()); self.stoppable(move || { s.store(true, Ordering::SeqCst); p.kill() }) };
        let r = h.call(op, args, |_| {}, |p| self.pencere.send("tool:progress", &p.v));
        if stopped.load(Ordering::SeqCst) { return Err(durduruldu()) }
        r.map_err(|e| if e.code == "KAPANDI" { "İşlem beklenmedik şekilde durdu. Belgen değişmedi.".into() } else { e })
    }
    /// Her iş için yeni bir imza süreci açar ve iş bitince kapatır.
    pub fn signer(&self, op: &str, args: Deger, timeout: Duration) -> Sonuc<Deger> {
        let (tx, rx) = channel();
        let s = Surec::start(&self.motor, &["imza".as_ref()], false, move |o| { let _ = tx.send(o); })?;
        s.send(nesne!{ "op": op, "args": args });
        let r = rx.recv_timeout(timeout);
        s.kill();
        match r {
            Ok(Olay::Ileti(m)) => match m.get("error").v.as_str() { Some(e) => hata(e), None => Ok(m.get("result")) },
            Ok(Olay::Cikis(_)) => hata("İmza sürücüsü beklenmedik şekilde durdu."),
            Err(_) => hata("İmza işlemi yanıt vermedi. Kartı çıkarıp yeniden tak.")
        }
    }
    /// Sürücüler ayrı süreçlerde sorgulanır; biri takılırsa diğerlerinin kartları yine görünür.
    pub fn cards(&self) -> Sonuc<Value> {
        let libs: Vec<String> = self.signer("libraries", dizi![], Duration::from_secs(30))?.to()?;
        let found: Vec<Value> = std::thread::scope(|s| {
            let all: Vec<_> = libs.iter().map(|l| s.spawn(move || self.signer("cards", dizi![&l[..]], Duration::from_secs(15)))).collect();
            all.into_iter().filter_map(|t| t.join().ok()?.ok()).flat_map(|d| d.v.as_array().cloned().unwrap_or_default()).collect()
        });
        // Aynı kartı birden çok sürücü görebilir: sertifikası okunabilen ilk kayıt yeter.
        let mut seen = vec![];
        let cards: Vec<Value> = found.into_iter().filter(|c| {
            let k: Vec<String> = c["certs"].as_array().into_iter().flatten().map(|x| format!("{}|{}|{}", x["name"], x["issuer"], x["validTo"])).collect();
            !k.is_empty() && !seen.contains(&k) && { seen.push(k); true }
        }).collect();
        Ok(json!({ "drivers": libs.len(), "cards": cards }))
    }
    /// Motorun durma nedeni bu bilgisayardaki bir dosyaya yazılır: belge adı ve içeriği yazılmaz, hiçbir yere gönderilmez.
    fn log(&self, why: &str, exit: Option<i32>, op: &str, size: usize) {
        use std::io::Write;
        let file = self.veri.join("motor-gunlugu.txt");
        let line = json!({ "time": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true), "version": self.surum, "platform": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH), "why": why, "exit": exit, "op": op, "documentMB": size >> 20 });
        let big = std::fs::metadata(&file).is_ok_and(|m| m.len() > 100_000);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).write(true).append(!big).truncate(big).open(&file) { let _ = writeln!(f, "{line}"); }
    }
}

/// Art arda iş gönderilen süreç; dil verisi ve açık belge iki iş arasında kalır.
pub struct Yardimci { pub surec: Arc<Surec>, rx: Mutex<Receiver<Olay>>, dead: AtomicBool }
impl Yardimci {
    pub fn start(o: &Ortam, low: bool) -> Sonuc<Yardimci> {
        let (tx, rx) = channel();
        let surec = Surec::start(&o.motor, &["is".as_ref(), o.lib.as_os_str()], low, move |o| { let _ = tx.send(o); })?;
        Ok(Yardimci { surec, rx: Mutex::new(rx), dead: AtomicBool::new(false) })
    }
    pub fn dead(&self) -> bool { self.dead.load(Ordering::SeqCst) }
    pub fn call(&self, op: &str, args: Deger, mut reply: impl FnMut(Deger), mut progress: impl FnMut(Deger)) -> Sonuc<Deger> {
        let gone = |exit| {
            self.dead.store(true, Ordering::SeqCst);
            let (code, m) = if exit == Some(EXIT_MEMORY) { ("MEMORY", NO_MEMORY) } else { ("KAPANDI", "Bu sayfada okuma beklenmedik şekilde durdu.") };
            Err(Hata { code, message: m.into() })
        };
        if self.dead() { return gone(None) }
        self.surec.send(nesne!{ "op": op, "args": args });
        for o in self.rx.lock().unwrap().iter() {
            let m = match o { Olay::Ileti(m) => m, Olay::Cikis(c) => return gone(Some(c)) };
            let has = |k: &str| m.v.get(k).is_some();
            if has("reply") { reply(m.get("reply")) } else if has("progress") { progress(m.get("progress")) }
            else if let Some(e) = m.v.get("error").and_then(Value::as_str) { return hata(e) } else { return Ok(m.get("result")) }
        }
        gone(None)
    }
}
impl Drop for Yardimci { fn drop(&mut self) { self.surec.kill() } }

/// Parola da sürümün parçasıdır; parola koymak ve kaldırmak geri alınabilir.
#[derive(Clone)]
pub struct Surum { pub bytes: Bayt, pub password: String }
struct Is { op: String, args: Deger, ms: Duration, deadline: Option<Instant>, /** Bellek yetmediği için temiz süreçte ikinci kez deneniyor. */ again: bool, tx: Sender<Sonuc<Deger>> }
#[derive(Default)]
struct Ic {
    child: Option<(u64, Arc<Surec>)>, gen_: u64,
    /// Belge süreçte açıldı; istekler gönderilebilir.
    ready: bool,
    /// Süreç açılıştan beri bir iş bitirdi; belleği artık temiz sayılmaz.
    used: bool,
    /// Yanıt bekleyenler, gönderildikleri sırayla.
    jobs: BTreeMap<u64, Is>, next: u64, closed: bool, /** Boş kaldığı an. */ idle: Option<Instant>,
    /// Süreç, `surum`a henüz yazılmamış bir değişikliği taşıyor.
    ahead: bool, opening: Option<Instant>, size: usize
}
/// Belge süreciyle konuşur. Süreç ölürse yalnızca o sırada işlenen istek başarısız olur; bekleyenler yeni süreçte sürer.
pub struct Motor { ort: Arc<Ortam>, no: u64, ic: Mutex<Ic>, pub surum: Mutex<Surum>, me: OnceLock<Weak<Motor>> }

fn lost(why: &str, op: &str) -> Hata {
    const SAFE: &str = "Belgen ve önceki değişikliklerin duruyor.";
    let (code, message) = match (why, op) {
        ("MEMORY", "render") => ("MEMORY", "Bu sayfanın görüntüsü çok büyük, bellek yetmedi. Diğer sayfaları kullanabilirsin.".into()),
        ("MEMORY", "open") => ("MEMORY", "Bu belgeyi açmaya bellek yetmedi. Diğer programları kapatıp yeniden dene.".into()),
        ("MEMORY", _) => ("MEMORY", format!("Bu işlem için bellek yetmedi. {SAFE} Diğer programları kapatıp yeniden dene.")),
        ("TIMEOUT", "open") => ("TIMEOUT", "Belgenin açılması çok uzun sürdüğü için durduruldu.".into()),
        ("TIMEOUT", _) => ("TIMEOUT", format!("Bu işlem çok uzun sürdüğü için durduruldu. {SAFE}")),
        (_, "open") => ("CRASHED", "Bu belge açılırken beklenmedik bir sorun oldu.".into()),
        _ => ("CRASHED", format!("Bu işlem beklenmedik şekilde durdu. {SAFE}"))
    };
    Hata { code, message }
}
fn time_for(op: &str, args: &Deger) -> Duration {
    if op != "apply" { return TIMEOUT }
    let e = &args.v[0];
    let each = |l: &Value| Duration::from_secs(5) * l.as_array().map_or(0, |a| a.len() as u32);
    match e["type"].as_str().unwrap_or("") {
        // Her sayfanın yazılışı belge büyüdükçe uzar; uzun taramada saatler süren okuma, son adımda sınıra takılıp boşa gitmesin.
        "many" => (TIMEOUT * 15).max(each(&e["edits"])),
        "shrink" | "redact" | "overlay" => TIMEOUT * 15,
        _ => TIMEOUT + each(&e["pages"])
    }
}
/// Motorun bildirdiği kodlar.
fn code(s: &str) -> &'static str { ["PASSWORD", "MEMORY", "CRASHED", "TIMEOUT", "CLOSED"].into_iter().find(|c| *c == s).unwrap_or("MOTOR") }

impl Motor {
    pub fn new(ort: Arc<Ortam>, surum: Surum) -> Arc<Motor> {
        let m = Arc::new(Motor { no: ort.sayac.fetch_add(1, Ordering::Relaxed), ort, ic: Mutex::default(), surum: Mutex::new(surum), me: OnceLock::new() });
        let weak = Arc::downgrade(&m);
        let _ = m.me.set(weak.clone());
        std::thread::spawn(move || loop { std::thread::sleep(Duration::from_millis(500)); let Some(m) = weak.upgrade() else { break }; if !m.tick() { break } });
        m
    }
    pub fn ask(&self, op: &str, args: Deger) -> Sonuc<Deger> { self.post(op, args)?.recv().unwrap_or_else(|_| Err(lost("CRASHED", op))) }
    pub fn get<T: serde::de::DeserializeOwned>(&self, op: &str, args: Deger) -> Sonuc<T> { self.ask(op, args)?.to() }
    /// Belgeyi değiştirir. “Durdur” denince süreç bırakılır; belge burada durduğu için değişiklik hiç olmamış olur.
    pub fn apply(&self, args: Deger) -> Sonuc<Deger> {
        let rx = self.post("apply", args)?;
        let me = self.me.get().unwrap().clone();
        let _k = self.ort.stoppable(move || if let Some(m) = me.upgrade() { m.stop() });
        rx.recv().unwrap_or_else(|_| Err(lost("CRASHED", "apply")))
    }
    fn stop(&self) {
        let mut i = self.ic.lock().unwrap();
        let Some(id) = i.jobs.iter().find(|(_, j)| j.op == "apply").map(|(id, _)| *id) else { return };
        let j = i.jobs.remove(&id).unwrap();
        self.restart(&mut i);
        let _ = j.tx.send(Err(durduruldu()));
    }
    /// İsteği sıraya koyar; yanıt kanaldan okunur.
    pub fn post(&self, op: &str, args: Deger) -> Sonuc<Receiver<Sonuc<Deger>>> {
        let (tx, rx) = channel();
        let mut i = self.ic.lock().unwrap();
        if i.closed { return Err(Hata { code: "CLOSED", message: "Belge kapatıldı.".into() }) }
        self.ort.son.store(self.no, Ordering::Relaxed);
        i.next += 1;
        let id = i.next;
        i.jobs.insert(id, Is { op: op.into(), ms: time_for(op, &args), args: args.clone(), deadline: None, again: false, tx });
        if i.child.is_none() { self.start(&mut i) }
        else if i.ready { i.child.as_ref().unwrap().1.send(nesne!{ "id": id as usize, "op": op, "args": args }); Self::watch(&mut i) }
        Ok(rx)
    }
    fn start(&self, i: &mut Ic) {
        i.gen_ += 1;
        (i.ready, i.used, i.idle) = (false, false, None);
        let (g, me) = (i.gen_, self.me.get().unwrap().clone());
        let s = match Surec::start(&self.ort.motor, &["belge".as_ref(), self.ort.lib.as_os_str()], false, move |o| if let Some(m) = me.upgrade() { m.on(g, o) }) {
            Ok(s) => s,
            Err(e) => { eprintln!("Motor başlatılamadı: {e}"); return Self::reject_all(i, &lost("CRASHED", "open")) }
        };
        let v = self.surum.lock().unwrap().clone();
        i.size = v.bytes.len();
        s.send(nesne!{ "id": 0usize, "op": "open", "args": dizi![v.bytes, v.password] });
        i.child = Some((g, s));
        i.opening = Some(Instant::now() + TIMEOUT);
    }
    fn on(&self, g: u64, o: Olay) {
        let mut i = self.ic.lock().unwrap();
        if i.child.as_ref().is_none_or(|c| c.0 != g) { return }
        let m = match o { Olay::Ileti(m) => m, Olay::Cikis(c) => return self.fail(&mut i, if c == EXIT_MEMORY { "MEMORY" } else { "CRASHED" }, Some(c)) };
        let r = match m.v.get("error") { Some(e) => Err(Hata { code: code(e["code"].as_str().unwrap_or("")), message: e["message"].as_str().unwrap_or("").into() }), None => Ok(m.get("result")) };
        if m.v["id"] == 0 {
            i.opening = None;
            if let Err(e) = r { Self::drop_child(&mut i); return Self::reject_all(&mut i, &e) }
            i.ready = true;
            let s = i.child.as_ref().unwrap().1.clone();
            for (id, j) in &i.jobs { s.send(nesne!{ "id": *id as usize, "op": &j.op[..], "args": j.args.clone() }) }
        } else {
            i.used = true;
            if let Some(j) = m.v["id"].as_u64().and_then(|id| i.jobs.remove(&id)) { i.ahead |= j.op == "apply" && r.is_ok(); let _ = j.tx.send(r); }
        }
        Self::watch(&mut i);
    }
    /// Süreç durdu ya da durdurulacak: istekler sırayla işlendiği için sorumlusu baştaki istektir.
    fn fail(&self, i: &mut Ic, why: &str, exit: Option<i32>) {
        let (ready, used) = (i.ready, i.used);
        Self::drop_child(i);
        self.ort.log(why, exit, if ready { i.jobs.values().next().map_or("", |j| &j.op) } else { "open" }, i.size);
        if !ready { return Self::reject_all(i, &lost(why, "open")) }
        let Some(mut e) = i.jobs.first_entry() else { return };
        e.get_mut().deadline = None;
        // Önceki işlerden kalan bellek yer tutmuş olabilir; temiz süreçte yetebilir.
        if why == "MEMORY" && used && !e.get().again { e.get_mut().again = true } else { let j = e.remove(); let _ = j.tx.send(Err(lost(why, &j.op))); }
        if !i.jobs.is_empty() { self.start(i) }
    }
    /// İstekler sırayla işlenir; süre, isteğin sırası gelince başlar. Uzun bir işin arkasında bekleyen istek onu durdurmaz.
    fn watch(i: &mut Ic) {
        i.idle = i.jobs.is_empty().then(Instant::now);
        if let Some(j) = i.jobs.values_mut().next() { let ms = j.ms; j.deadline.get_or_insert_with(|| Instant::now() + ms); }
    }
    fn tick(&self) -> bool {
        let mut i = self.ic.lock().unwrap();
        let past = |t: Option<Instant>| t.is_some_and(|t| t <= Instant::now());
        if past(i.opening) || (i.ready && past(i.jobs.values().next().and_then(|j| j.deadline))) { self.fail(&mut i, "TIMEOUT", None) }
        else if i.idle.is_some_and(|t| t.elapsed() >= self.ort.patience(self.no)) { Self::drop_child(&mut i) }
        !i.closed
    }
    fn reject_all(i: &mut Ic, e: &Hata) { for j in std::mem::take(&mut i.jobs).into_values() { let _ = j.tx.send(Err(e.clone())); } }
    fn drop_child(i: &mut Ic) { (i.ready, i.ahead, i.idle, i.opening) = (false, false, None, None); if let Some((_, c)) = i.child.take() { c.kill() } }
    /// `apply` sonucunu güncel sürüm yapar. O sırada süreç yenilendiyse eski baytlarla açılmıştır; bırakılır.
    pub fn accept(&self, v: Surum) {
        let mut i = self.ic.lock().unwrap();
        *self.surum.lock().unwrap() = v;
        if !std::mem::take(&mut i.ahead) { self.restart(&mut i) }
    }
    pub fn pid(&self) -> Option<u32> { self.ic.lock().unwrap().child.as_ref().map(|c| c.1.pid) }
    /// Süreci bırakır; bekleyen ve sonraki istekler en güncel baytlarla açılan temiz bir süreçte yapılır.
    pub fn kill(&self) { self.restart(&mut self.ic.lock().unwrap()) }
    fn restart(&self, i: &mut Ic) {
        Self::drop_child(i);
        i.jobs.values_mut().for_each(|j| j.deadline = None);
        if !i.jobs.is_empty() { self.start(i) }
    }
    pub fn close(&self) { let mut i = self.ic.lock().unwrap(); i.closed = true; Self::drop_child(&mut i); Self::reject_all(&mut i, &Hata { code: "CLOSED", message: "Belge kapatıldı.".into() }) }
}
impl Drop for Motor { fn drop(&mut self) { if let Ok(i) = self.ic.get_mut() { Self::drop_child(i) } } }
#[cfg(test)]
mod tests {
    use super::*;
    /// Verilen kodla hemen kapanan süreç.
    fn dying(code: i32) -> Yardimci {
        let (tx, rx) = channel();
        let (exe, flag) = if cfg!(windows) { ("cmd", "/c") } else { ("sh", "-c") };
        let surec = Surec::start(exe.as_ref(), &[flag.as_ref(), format!("exit {code}").as_ref()], false, move |o| { let _ = tx.send(o); }).unwrap();
        Yardimci { surec, rx: Mutex::new(rx), dead: AtomicBool::new(false) }
    }
    #[test]
    fn helper_tells_when_memory_ran_out() {
        for (exit, code, message) in [(EXIT_MEMORY, "MEMORY", NO_MEMORY), (70, "KAPANDI", "Bu sayfada okuma beklenmedik şekilde durdu.")] {
            let h = dying(exit);
            let e = h.call("scanRun", dizi![], |_| {}, |_| {}).err().unwrap();
            assert_eq!((e.code, &e.message[..], h.dead()), (code, message, true));
        }
    }
    #[test]
    fn lost_work_says_what_to_do() {
        let t = |why, op| lost(why, op).message;
        assert!(["open", "apply"].iter().all(|op| t("MEMORY", op).ends_with("Diğer programları kapatıp yeniden dene.")));
        assert!(["MEMORY", "CRASHED", "TIMEOUT"].iter().all(|why| t(why, "apply").contains("Belgen ve önceki değişikliklerin duruyor.")));
    }
    struct Sessiz;
    impl Pencere for Sessiz {
        fn ask(&self, _: &crate::pencere::Soru) -> usize { 0 }
        fn pick(&self, _: &crate::pencere::Secim) -> Vec<PathBuf> { vec![] }
        fn save(&self, _: &str, _: Option<(&str, &str)>) -> Option<PathBuf> { None }
        fn send(&self, _: &str, _: &Value) {}
        fn open_path(&self, _: &std::path::Path) -> bool { false }
        fn open_url(&self, _: &str) -> bool { false }
        fn show_in_folder(&self, _: &std::path::Path) {}
        fn clipboard(&self) -> crate::pencere::Pano { crate::pencere::Pano::Bos }
        fn copy_image(&self, _: usize, _: usize, _: Vec<u8>) -> Sonuc<()> { Ok(()) }
        fn web_pdf(&self, _: &crate::pencere::Hedef, _: crate::pencere::WebSecenek) -> Sonuc<Vec<u8>> { hata("yok") }
        fn print(&self, _: &Arc<crate::belge::Belge>) -> Sonuc<()> { Ok(()) }
        fn full_screen(&self, _: bool) {}
        fn theme(&self, _: bool) {}
        fn close(&self) {}
        fn quit(&self) {}
    }
    /// Son kullanılan belge uzun, arkadaki kısa bekler; tarama sürerken ikisi de çabuk bırakılır. İç içe iki taramada biri bitince süre uzamaz.
    #[test]
    fn idle_time_depends_on_use_and_scanning() {
        let p = PathBuf::new;
        let o = Ortam::new(p(), p(), p(), p(), p(), "0", true, Arc::new(Sessiz));
        o.son.store(7, Ordering::Relaxed);
        let now = || (o.patience(7), o.patience(8));
        assert_eq!(now(), (IDLE, IDLE_BACK));
        let a = o.thrift();
        let b = o.thrift();
        assert_eq!(now(), (IDLE_SCAN, IDLE_SCAN));
        drop(a);
        assert_eq!(now(), (IDLE_SCAN, IDLE_SCAN));
        drop(b);
        assert_eq!(now(), (IDLE, IDLE_BACK));
        // Hata ile yarıda kalan tarama da süreyi eski hâline döndürür.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { let _az = o.thrift(); std::panic::resume_unwind(Box::new(())) }));
        assert_eq!(now(), (IDLE, IDLE_BACK));
    }
}
