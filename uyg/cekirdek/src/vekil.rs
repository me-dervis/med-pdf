//! Sistemde tanımlı ara sunucu (şirket ve okul ağları). Ortam değişkeni varsa o geçerlidir. Motor da bu dosyayı kullanır.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use ureq::Proxy;

const KEEP: Duration = Duration::from_secs(600);
/// Bulunan ara sunucular: köken → ne zaman bakıldı, ne bulundu.
type Bulunan = HashMap<String, (Instant, Option<String>)>;
/// Bu adrese hangi ara sunucuyla gidileceği. Ağ değişebilir; yanıt on dakika saklanır.
pub fn for_url(url: &str) -> Option<Proxy> {
    if let Some(p) = Proxy::try_from_env() { return Some(p) }
    static CACHE: Mutex<Option<Bulunan>> = Mutex::new(None);
    let (secure, host) = split(url)?;
    if local(&host) { return None }
    let key = format!("{secure}{host}");
    let known = CACHE.lock().unwrap().get_or_insert_default().get(&key).filter(|(t, _)| t.elapsed() < KEEP).map(|(_, p)| p.clone());
    let found = known.unwrap_or_else(|| { let p = sistem::find(url, secure, &host); CACHE.lock().unwrap().get_or_insert_default().insert(key, (Instant::now(), p.clone())); p });
    Proxy::new(&found?).ok()
}
fn split(url: &str) -> Option<(bool, String)> {
    let (scheme, rest) = url.split_once("://")?;
    let auth = rest.split(['/', '?', '#']).next()?.rsplit('@').next()?;
    let host = if let Some(v6) = auth.strip_prefix('[') { v6.split(']').next()? } else { auth.split(':').next()? };
    (!host.is_empty()).then(|| (scheme.eq_ignore_ascii_case("https"), host.to_ascii_lowercase()))
}
fn local(host: &str) -> bool { host == "localhost" || host.ends_with(".localhost") || host == "::1" || host.starts_with("127.") }
/// `sunucu:8080` ya da `http=a:80;https=b:81` biçiminden bu adrese uyanı.
#[cfg(any(windows, test))]
fn pick(list: &str, secure: bool) -> Option<String> {
    let all: Vec<&str> = list.split([';', ' ']).map(str::trim).filter(|s| !s.is_empty()).collect();
    let want = if secure { "https=" } else { "http=" };
    let one = all.iter().find_map(|s| s.get(..want.len()).filter(|h| h.eq_ignore_ascii_case(want)).map(|_| &s[want.len()..])).or_else(|| all.iter().copied().find(|s| !s.contains('=')))?;
    Some(if one.contains("://") { one.into() } else { format!("http://{one}") })
}
/// Ara sunucu kullanılmayacak adresler: `*.kurum.local;10.*;<local>`.
#[cfg(any(not(target_os = "linux"), test))]
fn skipped(list: &str, host: &str) -> bool {
    list.split([';', ',', ' ']).map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).any(|p| {
        if p == "<local>" { return !host.contains('.') }
        match (p.strip_prefix('*'), p.strip_suffix('*')) { (Some(e), _) => host.ends_with(e), (_, Some(s)) => host.starts_with(s), _ => host == p }
    })
}
#[cfg(windows)]
mod sistem {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    #[repr(C)] struct Tarayici { auto: i32, script: *mut u16, proxy: *mut u16, bypass: *mut u16 }
    #[repr(C)] struct Secenek { flags: u32, detect: u32, script: *const u16, reserved: *mut c_void, reserved2: u32, login: i32 }
    #[repr(C)] struct Bilgi { kind: u32, proxy: *mut u16, bypass: *mut u16 }
    #[link(name = "winhttp", kind = "raw-dylib")]
    unsafe extern "system" {
        fn WinHttpGetIEProxyConfigForCurrentUser(c: *mut Tarayici) -> i32;
        fn WinHttpOpen(agent: *const u16, access: u32, proxy: *const u16, bypass: *const u16, flags: u32) -> *mut c_void;
        fn WinHttpSetTimeouts(h: *mut c_void, resolve: i32, connect: i32, send: i32, receive: i32) -> i32;
        fn WinHttpGetProxyForUrl(h: *mut c_void, url: *const u16, o: *mut Secenek, i: *mut Bilgi) -> i32;
        fn WinHttpCloseHandle(h: *mut c_void) -> i32;
    }
    #[link(name = "kernel32", kind = "raw-dylib")]
    unsafe extern "system" { fn GlobalFree(p: *mut c_void) -> *mut c_void; }
    fn take(p: *mut u16) -> String {
        if p.is_null() { return String::new() }
        unsafe { let n = (0..).take_while(|&i| *p.add(i) != 0).count(); let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, n)); GlobalFree(p.cast()); s }
    }
    fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
    /// Önce ağın kendi ayarı (otomatik algılama ya da betik), yoksa elle yazılan sunucu.
    pub fn find(url: &str, secure: bool, host: &str) -> Option<String> {
        let mut c = Tarayici { auto: 0, script: null_mut(), proxy: null_mut(), bypass: null_mut() };
        if unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut c) } == 0 { return None }
        let (script, proxy, bypass) = (take(c.script), take(c.proxy), take(c.bypass));
        if c.auto != 0 || !script.is_empty() {
            let (u, s) = (wide(url), wide(&script));
            let mut i = Bilgi { kind: 0, proxy: null_mut(), bypass: null_mut() };
            let ok = unsafe {
                let h = WinHttpOpen(wide("MED-PDF").as_ptr(), 1, null(), null(), 0);
                if h.is_null() { 0 } else {
                    WinHttpSetTimeouts(h, 5000, 5000, 5000, 5000);
                    let mut o = Secenek { flags: (c.auto != 0) as u32 | if script.is_empty() { 0 } else { 2 }, detect: if c.auto != 0 { 3 } else { 0 }, script: if script.is_empty() { null() } else { s.as_ptr() }, reserved: null_mut(), reserved2: 0, login: 1 };
                    let ok = WinHttpGetProxyForUrl(h, u.as_ptr(), &mut o, &mut i);
                    WinHttpCloseHandle(h);
                    ok
                }
            };
            let (p, b) = (take(i.proxy), take(i.bypass));
            if ok != 0 { return if i.kind == 3 && !super::skipped(&b, host) { super::pick(&p, secure) } else { None } }
        }
        if super::skipped(&bypass, host) { None } else { super::pick(&proxy, secure) }
    }
}
/// `scutil --proxy` çıktısı.
#[cfg(any(target_os = "macos", test))]
fn mac(text: &str, secure: bool, host: &str) -> Option<String> {
    let get = |k: &str| text.lines().find_map(|l| l.trim().strip_prefix(k)?.trim_start().strip_prefix(':').map(|v| v.trim().to_string()));
    let except: Vec<String> = text.split("ExceptionsList").nth(1).and_then(|t| t.split('}').next()).into_iter().flat_map(|t| t.lines().filter_map(|l| l.split_once(" : ").map(|(_, v)| v.trim().to_string()))).filter(|v| !v.contains('{')).collect();
    let p = if secure { "HTTPS" } else { "HTTP" };
    if get(&format!("{p}Enable")).as_deref() != Some("1") || skipped(&except.join(";"), host) { return None }
    Some(format!("http://{}:{}", get(&format!("{p}Proxy"))?, get(&format!("{p}Port")).unwrap_or_else(|| "80".into())))
}
#[cfg(target_os = "macos")]
mod sistem {
    pub fn find(_: &str, secure: bool, host: &str) -> Option<String> {
        let o = std::process::Command::new("/usr/sbin/scutil").arg("--proxy").output().ok()?;
        super::mac(&String::from_utf8_lossy(&o.stdout), secure, host)
    }
}
#[cfg(not(any(windows, target_os = "macos")))]
mod sistem {
    /// GNOME ve türevlerinin ağ ayarı; KDE ortam değişkenlerini kendisi verir.
    pub fn find(_: &str, secure: bool, host: &str) -> Option<String> {
        let get = |at: &str, k: &str| { let o = std::process::Command::new("gsettings").args(["get", at, k]).output().ok()?; o.status.success().then(|| String::from_utf8_lossy(&o.stdout).trim().trim_matches('\'').to_string()) };
        if get("org.gnome.system.proxy", "mode")? != "manual" { return None }
        if get("org.gnome.system.proxy", "ignore-hosts").is_some_and(|l| l.trim_matches(['[', ']']).split(',').any(|p| { let p = p.trim().trim_matches('\''); p == host || p.strip_prefix('*').is_some_and(|e| host.ends_with(e)) })) { return None }
        let at = format!("org.gnome.system.proxy.{}", if secure { "https" } else { "http" });
        let (h, p) = (get(&at, "host")?, get(&at, "port")?);
        (!h.is_empty() && p != "0").then(|| format!("http://{h}:{p}"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn system_settings_are_understood() {
        assert_eq!(split("https://a.b:81/x?y"), Some((true, "a.b".into())));
        assert_eq!(split("http://[::1]:5/").unwrap().1, "::1");
        assert!(for_url("http://127.0.0.1:9/").is_none() || std::env::var_os("ALL_PROXY").is_some());
        // Bu bilgisayarın gerçek ayarı okunur; bulunan adres geçerli olmalı.
        if let Some(p) = sistem::find("https://github.com/", true, "github.com") { assert!(Proxy::new(&p).is_ok(), "{p}") }
        assert_eq!(pick("vekil:8080", true).unwrap(), "http://vekil:8080");
        assert_eq!(pick("http=a:1;https=b:2", true).unwrap(), "http://b:2");
        assert_eq!(pick("http=a:1;https=b:2", false).unwrap(), "http://a:1");
        assert_eq!(pick("ftp=a:1", true), None);
        assert!(skipped("*.kurum.local;10.*;<local>", "x.kurum.local") && skipped("10.*", "10.0.0.4") && skipped("<local>", "sunucu") && !skipped("*.kurum.local;<local>", "github.com"));
        let t = "<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n    1 : 169.254/16\n  }\n  HTTPEnable : 0\n  HTTPSEnable : 1\n  HTTPSPort : 3128\n  HTTPSProxy : vekil.kurum\n}\n";
        assert_eq!(mac(t, true, "github.com").unwrap(), "http://vekil.kurum:3128");
        assert_eq!(mac(t, true, "x.local"), None);
        assert_eq!(mac(t, false, "github.com"), None);
    }
}
