//! macOS ve Linux: internet sayfasını ya da yerel HTML dosyasını PDF'e çevirme. Sayfa; oturumu, izinleri ve uygulamaya erişimi olmayan gizli bir pencerede açılır.
use cekirdek::araclar::belge_disi::{self as adres, Yanit, fetch};
use cekirdek::ileti::{Sonuc, hata};
use cekirdek::pencere::{Hedef, WebSecenek};
use std::path::{Path, PathBuf};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const SEMA: &str = "medpdf-web";
/// Yerel dosya gösteren pencerelerin adı. İnternet sayfaları başka ad alır; bilgisayardaki dosyaları isteyemez.
pub const YEREL: &str = "web-yerel-";
/// Yerel sayfa bu kapıdan okunur: yanındaki resim ve biçimler gelir, betik çalışmaz, internete ve paylaşımlara çıkılamaz.
pub fn file(u: &tauri::http::Uri) -> tauri::http::Response<Vec<u8>> {
    let p = percent_encoding::percent_decode_str(u.path()).decode_utf8_lossy().into_owned();
    let kind = match p.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() { "htm" | "html" | "xhtml" => "text/html", "css" => "text/css", "svg" => "image/svg+xml", "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "woff2" => "font/woff2", _ => "application/octet-stream" };
    let b = tauri::http::Response::builder().header("content-security-policy", format!("default-src {SEMA}: data: blob: 'unsafe-inline'; script-src 'none'; connect-src 'none'; form-action 'none'"));
    let path = Path::new(&p);
    match path.is_absolute().then(|| std::fs::read(path).ok()).flatten() { Some(d) => b.header("content-type", kind).body(d), None => b.status(404).body(vec![]) }.unwrap()
}
/// Sayfanın içeriği kadar boyu. Linux'ta gizli pencere küçülmeyebilir; o zaman en alttaki öğeye bakılır.
const BOY: &str = "(()=>{const d=document.documentElement,s=d.scrollHeight;if(s>innerHeight)return s;let m=d.getBoundingClientRect().bottom+scrollY;for(const e of document.body?document.body.querySelectorAll('*'):[]){const b=e.getBoundingClientRect();if(b.height)m=Math.max(m,b.bottom+scrollY)}return Math.ceil(Math.min(s,m))})()";
fn value(w: &WebviewWindow, js: &str) -> String {
    let (tx, rx) = channel();
    let _ = w.eval_with_callback(js, move |s| { let _ = tx.send(s); });
    rx.recv_timeout(Duration::from_secs(10)).unwrap_or_default()
}
pub struct Kagit { pub w: f64, pub h: f64, pub landscape: bool, pub background: bool }
pub fn pdf(h: &AppHandle, t: &Hedef, o: WebSecenek, write: impl Fn(&WebviewWindow, &Path, Kagit) -> Sonuc<()>) -> Sonuc<Vec<u8>> {
    let local = matches!(t, Hedef::Dosya(_));
    let url = match t {
        Hedef::Adres(u) => WebviewUrl::External(Url::parse(u).map_err(|_| adres::GENEL)?),
        Hedef::Dosya(p) => { let u = Url::from_file_path(p).map_err(|_| "Dosya bulunamadı. Taşınmış ya da silinmiş olabilir.")?; WebviewUrl::CustomProtocol(Url::parse(&format!("{SEMA}://localhost{}", u.path())).unwrap()) }
    };
    // Sistemin web görünümü açılamayan sayfanın nedenini söylemez, PDF'i de vermez; adrese ayrıca bakılır.
    let probe = match t { Hedef::Adres(u) => { let (u, (tx, rx)) = (u.clone(), channel()); std::thread::spawn(move || tx.send(fetch(&u))); Some(rx) } _ => None };
    let (tx, rx) = channel();
    #[cfg(target_os = "linux")]
    let failed = tx.clone();
    let mut b = WebviewWindowBuilder::new(h, format!("{}{}", if local { YEREL } else { "web-" }, cekirdek::dosya::uuid()), url).visible(false).focused(false).inner_size(1100.0, 1500.0).incognito(true)
        .on_navigation(move |u| if local { u.scheme() == SEMA } else { matches!(u.scheme(), "http" | "https" | "about" | "data" | "blob") }).on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny).on_download(|_, _| false)
        .on_page_load(move |_, p| if p.event() == tauri::webview::PageLoadEvent::Finished { let _ = tx.send(true); });
    if local { b = b.disable_javascript() }
    // Kapılar Linux'ta klasör başına bir kez tanıtılır, gizli pencerenin ortamı ise her seferinde yenidir. Klasör ayrı olmazsa ikinci yerel sayfa açılmaz.
    #[cfg(target_os = "linux")]
    let own = crate::app().ort.gecici.join(format!("medpdf-web-{}", cekirdek::dosya::uuid()));
    #[cfg(target_os = "linux")]
    { b = b.data_directory(own.clone()) }
    let w = b.build().map_err(|_| "Sayfa PDF’e çevrilemedi.")?;
    #[cfg(target_os = "linux")]
    crate::linux::watch(&w, failed);
    let out: PathBuf = crate::app().ort.gecici.join(format!("medpdf-web-{}.pdf", cekirdek::dosya::uuid()));
    let r = (|| {
        let (mut end, mut found) = (Instant::now() + Duration::from_secs(45), None);
        loop {
            if found.is_none() && let Some(r) = probe.as_ref().and_then(|p| p.try_recv().ok()) {
                match r { Ok(Yanit::Pdf(b)) => return Ok(b), Ok(Yanit::Bos(c @ (204 | 205))) => return hata(adres::empty_page(c)), _ => {} }
                // Ara sunucu gereken ağlarda sayfa yine de açılabilir; kısa süre daha beklenir.
                if r.is_err() { end = end.min(Instant::now() + Duration::from_secs(10)) }
                found = Some(r);
            }
            // Mac, açılamayan sayfayı bildirmez; yükleme durduysa ve sayfa gelmediyse beklenmez.
            #[cfg(target_os = "macos")]
            if matches!(found, Some(Err(_))) && !crate::mac::loading(&w) {
                std::thread::sleep(Duration::from_millis(300));
                if rx.try_recv() != Ok(true) { return Err(found.and_then(Result::err).unwrap_or_else(|| adres::GENEL.into())) }
                break
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(true) => break,
                Ok(false) => return Err(found.or_else(|| probe.as_ref()?.recv_timeout(Duration::from_secs(10)).ok()).map_or_else(|| adres::GENEL.into(), |r| match r { Err(e) => e, Ok(Yanit::Bos(c)) => adres::empty_page(c).into(), _ => adres::GENEL.into() })),
                Err(_) if Instant::now() < end => {}
                Err(_) => return Err(found.and_then(Result::err).unwrap_or_else(|| "Sayfa 45 saniyede açılmadı. Biraz sonra yeniden dene.".into()))
            }
        }
        if let Some(p) = &probe && value(&w, "document.contentType").contains("application/pdf") {
            return match found.map_or_else(|| p.recv_timeout(Duration::from_secs(180)).unwrap_or_else(|_| hata(adres::SURE)), |r| r)? { Yanit::Pdf(b) => Ok(b), _ => hata("Bu adresteki PDF indirilemedi. Tarayıcınla indirip MED-PDF’te aç.") }
        }
        let mut tall = 0.0;
        if !local {
            // Aşağı indikçe yüklenen resimler de gelsin.
            let scroll = "window.__bitti=0;(async()=>{const e=Date.now()+6000;for(let y=0;y<document.documentElement.scrollHeight&&Date.now()<e;y+=900){scrollTo(0,y);await new Promise(r=>setTimeout(r,90))}scrollTo(0,0);window.__bitti=1})()";
            let _ = w.eval(scroll);
            let end = Instant::now() + Duration::from_secs(9);
            loop {
                let at = value(&w, "window.__bitti");
                if at == "1" || Instant::now() >= end { break }
                // Sayfa bu arada yenisiyle değiştiyse (kendini yönlendiren sayfa) baştan inilir.
                if at != "0" { let _ = w.eval(scroll); }
                std::thread::sleep(Duration::from_millis(100))
            }
            std::thread::sleep(Duration::from_millis(500));
            let found = found.or_else(|| probe.as_ref()?.try_recv().ok());
            if let Some(Ok(Yanit::Bos(code))) = found && value(&w, "document.body?document.body.childElementCount+document.body.innerText.trim().length:0") == "0" { return hata(adres::empty_page(code)) }
            // Alçak pencerede ölçülür; kısa sayfanın altında boşluk kalmaz.
            if o.whole { let _ = w.set_size(tauri::LogicalSize::new(1100.0, 100.0)); std::thread::sleep(Duration::from_millis(300)); tall = value(&w, BOY).parse().unwrap_or(0.0) }
        }
        let (pw, mut ph) = if tall > 0.0 { (11.46, f64::min(200.0, tall / 96.0 + 1.0)) } else { (8.27, 11.69) };
        loop {
            let _ = std::fs::remove_file(&out);
            write(&w, &out, Kagit { w: pw * 72.0, h: ph * 72.0, landscape: o.landscape, background: o.background })?;
            let b = std::fs::read(&out).ok().filter(|b| b.starts_with(b"%PDF")).ok_or("Sayfa PDF’e çevrilemedi.")?;
            // Baskı düzeni ekrandakinden biraz uzun olabilir; son satırlar ikinci sayfaya taştıysa kâğıt uzatılır.
            let n = if tall > 0.0 && ph < 200.0 { crate::app().ort.work("info", cekirdek::dizi![b.clone(), ""]).ok().and_then(|i| i.to::<serde_json::Value>().ok()).and_then(|i| i["pages"].as_array().map(Vec::len)).unwrap_or(1) } else { 1 };
            if n < 2 { return Ok(b) }
            ph = f64::min(200.0, if n > 2 { ph * (n as f64 - 0.8) } else { ph * 1.04 + 0.3 })
        }
    })();
    let _ = w.destroy();
    let _ = std::fs::remove_file(out);
    #[cfg(target_os = "linux")]
    let _ = std::fs::remove_dir_all(own);
    r
}
