//! Güncelleme: GitHub'daki son sürümün dosya listesi (`latest*.yml`) okunur, bu bilgisayarın kurulum dosyası indirilir, özeti denetlenir ve kullanıcı isteyince çalıştırılır.
use crate::ileti::{Sonuc, hata};
use crate::surec::Ortam;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
/// Linux dışında sistemin kendi güvenli bağlantısı kullanılır.
#[cfg(not(target_os = "linux"))]
const TLS: ureq::tls::TlsProvider = ureq::tls::TlsProvider::NativeTls;
#[cfg(target_os = "linux")]
const TLS: ureq::tls::TlsProvider = ureq::tls::TlsProvider::Rustls;

const EVERY: Duration = Duration::from_secs(6 * 3600);
#[derive(Debug, PartialEq, Clone)]
pub struct Dosya { pub url: String, pub sha512: String, pub size: u64 }
/// Yalnızca kullanılan alanlar okunur: sürüm ve dosyaların adı, özeti, boyu.
pub fn manifest(y: &str) -> Option<(String, Vec<Dosya>)> {
    let clean = |s: &str| s.trim().trim_matches(['\'', '"']).to_string();
    let version = clean(y.lines().find_map(|l| l.strip_prefix("version:"))?);
    let mut files: Vec<Dosya> = vec![];
    for l in y.lines().filter(|l| l.starts_with([' ', '-'])) {
        let l = l.trim_start();
        let (new, l) = match l.strip_prefix("- ") { Some(r) => (true, r.trim_start()), None => (false, l) };
        if new { files.push(Dosya { url: String::new(), sha512: String::new(), size: 0 }) }
        let (Some(f), Some((k, v))) = (files.last_mut(), l.split_once(':')) else { continue };
        match k { "url" => f.url = clean(v), "sha512" => f.sha512 = clean(v), "size" => f.size = clean(v).parse().unwrap_or(0), _ => {} }
    }
    // Dosya adı adres ya da klasör içeremez.
    files.retain(|f| !f.sha512.is_empty() && !f.url.starts_with('.') && f.url.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c)));
    (!version.is_empty() && version.bytes().all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))).then_some((version, files))
}
/// `a`, `b`den yeni mi. Deneme sürümleri (tireli) yeni sayılmaz.
pub fn newer(a: &str, b: &str) -> bool {
    if a.contains('-') { return false }
    let n = |s: &str| s.split('-').next().unwrap().split('.').map(|x| x.parse().unwrap_or(0)).chain([0; 4]).take(4).collect::<Vec<u64>>();
    n(a) > n(b) || (n(a) == n(b) && b.contains('-'))
}
fn list_name() -> &'static str { if cfg!(windows) { "latest.yml" } else if cfg!(target_os = "macos") { "latest-mac.yml" } else if cfg!(target_arch = "aarch64") { "latest-linux-arm64.yml" } else { "latest-linux.yml" } }
pub fn pick(files: &[Dosya], os: &str, arm: bool) -> Option<Dosya> {
    let end = match os { "windows" => ".exe", "macos" => ".dmg", _ => ".AppImage" };
    files.iter().find(|f| f.url.to_ascii_lowercase().ends_with(&end.to_ascii_lowercase()) && (os != "macos" || f.url.to_ascii_lowercase().contains("arm64") == arm)).cloned()
}
/// Bu adrese gidecek bağlantı; sistemin ara sunucusu varsa onun üzerinden. Bir dakika hiç veri gelmezse bağlantı kopmuş sayılır.
pub fn agent(url: &str) -> ureq::Agent {
    ureq::Agent::new_with_config(ureq::Agent::config_builder().proxy(crate::vekil::for_url(url)).timeout_per_read(Some(Duration::from_secs(60))).tls_config(ureq::tls::TlsConfig::builder().provider(TLS).root_certs(ureq::tls::RootCerts::PlatformVerifier).build()).timeout_connect(Some(Duration::from_secs(20))).timeout_recv_response(Some(Duration::from_secs(30))).user_agent("MED-PDF").build())
}
/// Güncelleme yalnızca güvenli bağlantıyla alınır; yönlendirmeler de.
fn get(url: &str) -> Result<ureq::http::Response<ureq::Body>, String> { agent(url).get(url).config().https_only(!url.starts_with("http://127.0.0.1:")).build().call().map_err(|e| e.to_string()) }
fn sum(p: &Path) -> Option<String> { let mut f = std::fs::File::open(p).ok()?; let mut h = Sha512::new(); let mut b = vec![0; 1 << 20]; loop { let n = f.read(&mut b).ok()?; if n == 0 { break } h.update(&b[..n]) } Some(STANDARD.encode(h.finalize())) }
/// Dosyayı indirir; özeti yayımlananla aynı değilse atar. Daha önce inmiş sağlam dosya yeniden indirilmez, eski sürümlerinki silinir.
pub fn fetch(dir: &Path, f: &Dosya, url: &str, mut percent: impl FnMut(u64)) -> Result<PathBuf, String> {
    let io = |e: std::io::Error| e.to_string();
    std::fs::create_dir_all(dir).map_err(io)?;
    let target = dir.join(&f.url);
    for e in std::fs::read_dir(dir).map_err(io)?.flatten() { if e.file_name() != *f.url { let _ = std::fs::remove_file(e.path()); } }
    if sum(&target).as_deref() == Some(&f.sha512) { return Ok(target) }
    let r = get(url)?;
    let size = if f.size > 0 { f.size } else { r.headers().get("content-length").and_then(|v| v.to_str().ok()?.parse().ok()).unwrap_or(0) };
    let part = dir.join(format!("{}.part", f.url));
    let (mut body, mut out, mut h, mut done, mut shown) = (r.into_body().into_reader(), std::fs::File::create(&part).map_err(io)?, Sha512::new(), 0u64, u64::MAX);
    let mut b = vec![0; 1 << 17];
    let r = loop {
        match body.read(&mut b) {
            Ok(0) => break Ok(()),
            Ok(n) => { h.update(&b[..n]); if let Err(e) = out.write_all(&b[..n]) { break Err(e.to_string()) } done += n as u64; if f.size > 0 && done > f.size { break Err("İnen dosya beklenenden büyük".into()) } }
            Err(e) => break Err(e.to_string())
        }
        let n = (done * 100).checked_div(size).unwrap_or(0).min(100);
        if n != shown { shown = n; percent(n) }
    };
    drop(out);
    let r = r.and_then(|_| if STANDARD.encode(h.finalize()) == f.sha512 { std::fs::rename(&part, &target).map_err(io) } else { Err("İnen dosya bozuk".into()) });
    if r.is_err() { let _ = std::fs::remove_file(&part); }
    r.map(|_| target)
}
/// Paket yöneticisiyle kurulan Linux paketi kendini yenileyemez; yeni sürüm yalnızca haber verilir.
fn by_hand() -> bool { cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none() }
/// Güncelleme, kullanıcıya iş düşmeden kurulabilir mi.
#[cfg(target_os = "macos")]
fn in_place() -> bool { yerinde::bundle().is_some() }
#[cfg(not(target_os = "macos"))]
fn in_place() -> bool { true }
#[derive(Default)]
struct Ic { state: Value, file: Option<(PathBuf, String)>, busy: bool, started: bool }
impl Ic {
    /// İndirme ile kurulum arasında günler geçebilir; dosya o arada değiştiyse unutulur ve çalıştırılmaz.
    fn intact(&mut self) -> Option<PathBuf> {
        self.file = self.file.take().filter(|(p, wanted)| sum(p).as_ref() == Some(wanted));
        self.file.as_ref().map(|f| f.0.clone())
    }
}
pub struct Guncelle { ort: Arc<Ortam>, repo: Option<String>, ic: Mutex<Ic> }
impl Guncelle {
    /// Güncelleme kaynağı yalnızca yayımlanan paketlerde bulunur (`guncelleme.txt`: sahip/depo).
    pub fn new(ort: Arc<Ortam>) -> Arc<Guncelle> {
        let repo = std::fs::read_to_string(ort.kaynak.join("guncelleme.txt")).ok().map(|s| s.trim().to_string()).filter(|s| s.split('/').count() == 2 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-/".contains(&c)));
        let state = json!({ "phase": if repo.is_some() { "idle" } else { "unsupported" } });
        Arc::new(Guncelle { ort, repo, ic: Mutex::new(Ic { state, ..Default::default() }) })
    }
    pub fn watch(self: &Arc<Self>, automatic: impl Fn() -> bool + Send + 'static) {
        if self.repo.is_none() { return }
        let me = self.clone();
        std::thread::spawn(move || loop { if automatic() { me.check(); } std::thread::sleep(EVERY) });
    }
    pub fn state(&self) -> Value { self.ic.lock().unwrap().state.clone() }
    pub fn set(&self, s: Value) { self.ic.lock().unwrap().state = s.clone(); self.ort.pencere.send("update:state", &s) }
    /// Yeni sürümü arar; varsa indirme arka planda başlar. Hata, durum olarak arayüze ulaşır.
    pub fn check(self: &Arc<Self>) -> Value {
        let Some(repo) = self.repo.clone() else { return self.state() };
        { let mut i = self.ic.lock().unwrap(); if i.busy || i.state["phase"] == "ready" { return i.state.clone() } i.busy = true }
        self.set(json!({ "phase": "checking" }));
        let r = self.look(&repo);
        if !matches!(r, Ok(true)) { self.ic.lock().unwrap().busy = false }
        if let Err(e) = r { self.failed(&e) }
        self.state()
    }
    fn failed(&self, e: &str) {
        eprintln!("Güncelleme: {e}");
        self.set(json!({ "phase": "error", "message": if e.contains("404") { "Güncelleme kaynağında yayımlanmış bir sürüm bulunamadı." } else { "Güncelleme alınamadı. İnternet bağlantını kontrol edip yeniden dene." } }))
    }
    /// `true`: indirme başladı.
    fn look(self: &Arc<Self>, repo: &str) -> Result<bool, String> {
        let text = get(&format!("https://github.com/{repo}/releases/latest/download/{}", list_name()))?.into_body().read_to_string().map_err(|e| e.to_string())?;
        let (version, files) = manifest(&text).ok_or("sürüm listesi okunamadı")?;
        if !newer(&version, &self.ort.surum) { self.set(json!({ "phase": "current" })); return Ok(false) }
        let notes: String = get(&format!("https://api.github.com/repos/{repo}/releases/tags/v{version}")).ok().and_then(|r| r.into_body().read_to_string().ok()).and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v["body"].as_str().map(plain)).unwrap_or_default();
        if by_hand() { self.set(json!({ "phase": "available", "version": version, "notes": notes })); return Ok(false) }
        let f = pick(&files, std::env::consts::OS, cfg!(target_arch = "aarch64")).ok_or("bu bilgisayar için kurulum dosyası yok")?;
        let url = format!("https://github.com/{repo}/releases/download/v{version}/{}", f.url);
        let me = self.clone();
        std::thread::spawn(move || {
            let show = |n: u64| me.set(json!({ "phase": "downloading", "version": version, "notes": notes, "percent": n }));
            show(0);
            let r = fetch(&me.ort.veri.join("guncelleme"), &f, &url, show);
            me.ic.lock().unwrap().busy = false;
            match r {
                Ok(p) => { me.ic.lock().unwrap().file = Some((p, f.sha512.clone())); let mut s = json!({ "phase": "ready", "version": version, "notes": notes }); if !in_place() { s["manual"] = json!(true) } me.set(s) }
                Err(e) => me.failed(&e)
            }
        });
        Ok(true)
    }
    pub fn started(&self) -> bool { self.ic.lock().unwrap().started }
    /// İndirme sayfasını tarayıcıda açar.
    pub fn page(&self) -> bool { self.repo.as_ref().is_some_and(|r| self.ort.pencere.open_url(&format!("https://github.com/{r}/releases/latest"))) }
    /// İnen dosya kurulmaya hazır mı. Belgeler kapatılmadan önce sorulur.
    pub fn prepared(&self) -> Sonuc<bool> {
        let mut i = self.ic.lock().unwrap();
        if i.file.is_none() || i.state["phase"] != "ready" { return Ok(false) }
        if i.intact().is_some() { return Ok(true) }
        drop(i);
        const M: &str = "İnen kurulum dosyası değişmiş ya da silinmiş. Güncellemeyi yeniden denetle.";
        self.set(json!({ "phase": "error", "message": M }));
        hata(M)
    }
    /// Kurulumu başlatır; çağıran uygulamayı kapatmalıdır. Kurulum menüsü görünmez. Mac'te uygulama yerinde yenilenemezse kurulum penceresi açılır.
    /// `quiet`: uygulama zaten kapanıyor; pencere göstermeden kurulur ve yeniden açılmaz.
    pub fn install(&self, quiet: bool) -> Sonuc<bool> {
        match self.prepared() { Ok(true) => {} Err(_) if quiet => return Ok(false), r => return r }
        let (p, mut s) = { let mut i = self.ic.lock().unwrap(); let Some(f) = &i.file else { return Ok(false) }; let r = (f.0.clone(), i.state.clone()); i.started = true; r };
        let version = s["version"].as_str().unwrap_or_default().to_string();
        if !quiet { s["phase"] = json!("installing"); self.set(s) }
        let r = self.begin(&p, &version, quiet);
        if let Err(e) = &r {
            eprintln!("Güncelleme: {e}");
            self.ic.lock().unwrap().started = false;
            self.set(json!({ "phase": "error", "message": "Güncelleme başlatılamadı. Yeniden denetle; yine olmazsa yeni sürümü indirme sayfasından kur." }));
        }
        Ok(r.is_ok())
    }
    #[cfg(target_os = "macos")]
    fn begin(&self, p: &Path, version: &str, quiet: bool) -> Result<(), String> {
        let r = yerinde::bundle().ok_or_else(|| "uygulama yerinde yenilenemez".to_string()).and_then(|app| yerinde::swap(p, &app, version).map(|old| (app, old)));
        match r { Ok((app, old)) => return after_exit(&old, &app, !quiet).map_err(|e| e.to_string()), Err(e) => eprintln!("Güncelleme: {e}") }
        if !quiet && self.ort.pencere.open_path(p) { Ok(()) } else { Err("kurulum dosyası açılamadı".into()) }
    }
    #[cfg(windows)]
    fn begin(&self, p: &Path, _: &str, quiet: bool) -> Result<(), String> { std::process::Command::new(p).args(if quiet { &["--updated", "/S"][..] } else { &["--updated", "--force-run"] }).spawn().map(|_| ()).map_err(|e| e.to_string()) }
    #[cfg(not(any(windows, target_os = "macos")))]
    fn begin(&self, p: &Path, _: &str, quiet: bool) -> Result<(), String> {
        use std::os::unix::fs::PermissionsExt;
        let app = PathBuf::from(std::env::var_os("APPIMAGE").ok_or("güncellenecek dosya bulunamadı")?);
        let tmp = app.with_extension("yeni");
        let r = std::fs::copy(p, &tmp).and_then(|_| std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))).and_then(|_| std::fs::rename(&tmp, &app)).and_then(|_| after_exit(Path::new(""), &app, !quiet));
        if r.is_err() { let _ = std::fs::remove_file(&tmp); }
        r.map_err(|e| e.to_string())
    }
    /// Yarıda kalmış yenilemenin uygulamanın yanında bıraktığı kopyalar.
    pub fn sweep(&self) {
        #[cfg(target_os = "macos")]
        if let Some(app) = yerinde::bundle() { yerinde::sweep(&app) }
    }
}
/// `Info.plist` içindeki sürüm.
pub fn bundle_version(app: &Path) -> Option<String> {
    let t = std::fs::read_to_string(app.join("Contents/Info.plist")).ok()?;
    Some(t.split("<key>CFBundleShortVersionString</key>").nth(1)?.split("<string>").nth(1)?.split("</string>").next()?.trim().to_string())
}
/// Uygulama kapanınca eski kopyayı siler ve istenirse yenisini açar. Açık uygulama kendi yerine ikinci kopya başlatamaz.
#[cfg(unix)]
pub fn after_exit(old: &Path, app: &Path, open: bool) -> std::io::Result<()> {
    let run = if !open { ":" } else if cfg!(target_os = "macos") { "open -n \"$3\"" } else { "exec \"$3\"" };
    let s = format!("i=0; while kill -0 \"$1\" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done; [ -z \"$2\" ] || rm -rf \"$2\"; {run}");
    std::process::Command::new("sh").args(["-c", &s, "sh", &std::process::id().to_string()]).arg(old).arg(app).spawn().map(|_| ())
}
#[cfg(target_os = "macos")]
mod yerinde {
    use super::{Path, PathBuf, bundle_version};
    use std::process::Command;
    fn run(c: &mut Command) -> Result<(), String> { let o = c.output().map_err(|e| e.to_string())?; if o.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&o.stderr).trim().into()) } }
    /// Çalışan uygulamanın paketi; kurulum diskinden ya da macOS'un salt okunur geçici yerinden açıldıysa yoktur.
    pub fn bundle() -> Option<PathBuf> {
        let app = std::env::current_exe().ok()?.ancestors().find(|a| a.extension().is_some_and(|e| e == "app"))?.to_path_buf();
        if app.starts_with("/Volumes") || app.to_string_lossy().contains("/AppTranslocation/") { return None }
        let probe = app.with_file_name(format!(".{}", crate::dosya::uuid()));
        std::fs::create_dir(&probe).ok()?;
        std::fs::remove_dir(probe).ok()?;
        Some(app)
    }
    /// Kurulum dosyasındaki uygulamayı denetleyip `app`in yerine koyar; eskisinin durduğu yeri verir. Yarıda kalırsa eski uygulama yerindedir.
    pub fn swap(dmg: &Path, app: &Path, version: &str) -> Result<PathBuf, String> {
        let io = |e: std::io::Error| e.to_string();
        let id = crate::dosya::uuid();
        let (disk, new, old) = (std::env::temp_dir().join(format!("medpdf-{id}")), app.with_file_name(format!(".medpdf-yeni-{id}.app")), app.with_file_name(format!(".medpdf-eski-{id}.app")));
        std::fs::create_dir(&disk).map_err(io)?;
        let r = run(Command::new("hdiutil").args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint"]).arg(&disk).arg(dmg)).and_then(|_| {
            let r = run(Command::new("ditto").arg(disk.join(app.file_name().unwrap())).arg(&new));
            let _ = run(Command::new("hdiutil").args(["detach", "-force"]).arg(&disk));
            r
        }).and_then(|_| run(Command::new("codesign").args(["--verify", "--deep", "--strict"]).arg(&new)))
            .and_then(|_| if bundle_version(&new).as_deref() == Some(version) { Ok(()) } else { Err("kurulum dosyasındaki sürüm beklenen değil".into()) })
            .and_then(|_| put(&new, app, &old));
        let _ = std::fs::remove_dir(&disk);
        if r.is_err() { let _ = std::fs::remove_dir_all(&new); }
        r
    }
    /// İki klasör tek adımda yer değiştirir: o anda elektrik kesilse bile yerinde çalışan bir uygulama kalır. Disk desteklemiyorsa sırayla taşınır. Eskisinin yeni yerini verir.
    fn put(new: &Path, app: &Path, old: &Path) -> Result<PathBuf, String> {
        use std::os::unix::ffi::OsStrExt;
        let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(|e| e.to_string());
        if unsafe { libc::renamex_np(c(new)?.as_ptr(), c(app)?.as_ptr(), libc::RENAME_SWAP) } == 0 { return Ok(new.into()) }
        std::fs::rename(app, old).map_err(|e| e.to_string())?;
        std::fs::rename(new, app).map_err(|e| { let _ = std::fs::rename(old, app); e.to_string() })?;
        Ok(old.into())
    }
    pub fn sweep(app: &Path) {
        for e in app.parent().and_then(|d| std::fs::read_dir(d).ok()).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if (n.starts_with(".medpdf-eski-") || n.starts_with(".medpdf-yeni-")) && n.ends_with(".app") { let _ = std::fs::remove_dir_all(e.path()); }
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        fn make(dir: &Path, v: &str) -> PathBuf {
            let app = dir.join("Deneme.app");
            std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
            std::fs::write(app.join("Contents/Info.plist"), format!("<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>d</string><key>CFBundleIdentifier</key><string>org.medpdf.deneme</string><key>CFBundleShortVersionString</key><string>{v}</string></dict></plist>")).unwrap();
            std::fs::copy("/bin/echo", app.join("Contents/MacOS/d")).unwrap();
            run(Command::new("codesign").args(["--force", "--sign", "-"]).arg(&app)).unwrap();
            app
        }
        #[test]
        fn bundle_is_replaced_or_left_alone() {
            let d = std::env::temp_dir().join(format!("medpdf-test-{}", crate::dosya::uuid()));
            let app = make(&d.join("kurulu"), "1.0.0");
            make(&d.join("yeni"), "2.0.0");
            let dmg = d.join("yeni.dmg");
            run(Command::new("hdiutil").args(["create", "-srcfolder"]).arg(d.join("yeni")).arg(&dmg)).unwrap();
            let count = || std::fs::read_dir(d.join("kurulu")).unwrap().count();
            assert!(swap(&dmg, &app, "3.0.0").is_err());
            assert_eq!((bundle_version(&app).as_deref(), count()), (Some("1.0.0"), 1));
            let old = swap(&dmg, &app, "2.0.0").unwrap();
            assert_eq!((bundle_version(&app).as_deref(), bundle_version(&old).as_deref(), count()), (Some("2.0.0"), Some("1.0.0"), 2));
            std::fs::remove_dir_all(d).unwrap();
        }
    }
}
/// Sürüm notu Markdown yazılır; arayüze düz metin gider.
fn plain(s: &str) -> String {
    s.replace('\r', "").lines().map(|l| { let l = l.trim(); let l = l.trim_start_matches('#').trim_start(); l.strip_prefix("- ").or(l.strip_prefix("* ")).map_or(l.to_string(), |r| format!("• {r}")).replace("**", "").replace('`', "") }).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n").chars().take(4000).collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    const YML: &str = "version: 0.21.6\nfiles:\n  - url: MED-PDF-0.21.6-arm64.dmg\n    sha512: aa==\n    size: 12\n  - url: 'MED-PDF-0.21.6-x64.dmg'\n    sha512: bb==\n    size: 13\n  - url: ../kotu.dmg\n    sha512: cc==\n    size: 1\npath: MED-PDF-0.21.6-arm64.dmg\nsha512: aa==\nreleaseDate: '2026-12-20T10:00:00.000Z'\n";
    #[test]
    fn list_is_read_and_filtered() {
        let (v, f) = manifest(YML).unwrap();
        assert_eq!((&v[..], f.len(), f[0].size), ("0.21.6", 2, 12));
        assert_eq!((pick(&f, "macos", true).unwrap().sha512, pick(&f, "macos", false).unwrap().sha512, pick(&f, "windows", false)), ("aa==".into(), "bb==".into(), None));
    }
    #[test]
    fn changed_installer_is_not_run() {
        let p = std::env::temp_dir().join(format!("medpdf-test-{}", crate::dosya::uuid()));
        std::fs::write(&p, "kurulum").unwrap();
        let mut i = Ic { file: Some((p.clone(), sum(&p).unwrap())), ..Default::default() };
        assert_eq!(i.intact(), Some(p.clone()));
        std::fs::write(&p, "baska").unwrap();
        assert!(i.intact().is_none() && i.file.is_none());
        std::fs::remove_file(p).unwrap();
    }
    #[test]
    fn versions_compare() {
        for (a, b, r) in [("1.0.0", "0.21.6", true), ("0.21.6", "0.21.6", false), ("0.9.0", "0.21.0", false), ("1.0.0", "1.0.0-rust.1", true), ("1.1.0-beta", "1.0.0", false), ("1.0", "1.0.0", false)] { assert_eq!(newer(a, b), r, "{a} {b}") }
        assert_eq!(plain("## Yeni\r\n\r\n- **Hızlı** tarama\n* `x`"), "Yeni\n• Hızlı tarama\n• x");
    }
}
