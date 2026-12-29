//! Windows'a özgü parçalar: soru penceresi, bırakılan dosyaların yolu, sayfa çökmesi ve internet sayfasını PDF'e çevirme.
use cekirdek::araclar::belge_disi::{self as adres, Yanit};
use cekirdek::ileti::{Sonuc, hata};
use cekirdek::pencere::{Hedef, Soru, Tur, WebSecenek};
use serde_json::json;
use std::path::Path;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize};
use windows::Win32::UI::Controls::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows_core::{HSTRING, Interface, PCWSTR, PWSTR, Result as Win};

/// İlk satır soru, altında açıklama; düğmeler metinleriyle durur.
pub fn ask(parent: i64, q: &Soru) -> usize {
    let text = |s: &str| HSTRING::from(s);
    let (title, message, detail) = (text("MED-PDF"), text(&q.message), text(&q.detail));
    let labels: Vec<HSTRING> = q.buttons.iter().map(|b| text(b)).collect();
    let buttons: Vec<TASKDIALOG_BUTTON> = labels.iter().enumerate().map(|(i, l)| TASKDIALOG_BUTTON { nButtonID: 100 + i as i32, pszButtonText: PCWSTR(l.as_ptr()) }).collect();
    let mut c = TASKDIALOGCONFIG { cbSize: size_of::<TASKDIALOGCONFIG>() as u32, hwndParent: HWND(parent as *mut _), dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW | TDF_SIZE_TO_CONTENT,
        pszWindowTitle: PCWSTR(title.as_ptr()), pszMainInstruction: PCWSTR(message.as_ptr()), pszContent: PCWSTR(detail.as_ptr()), cButtons: buttons.len() as u32, pButtons: buttons.as_ptr(), nDefaultButton: 100 + q.default as i32, ..Default::default() };
    c.Anonymous1.pszMainIcon = if q.kind == Tur::Uyari { TD_WARNING_ICON } else { PCWSTR::null() };
    let mut pressed = 0;
    match unsafe { TaskDialogIndirect(&c, Some(&mut pressed), None, None) } { Ok(()) if pressed >= 100 => (pressed - 100) as usize, _ => q.cancel }
}
/// Arayüzü çizen WebView2, Windows 11'de hazır gelir; eski Windows 10 kurulumlarında eksik olabilir.
fn installed() -> bool {
    let mut v = PWSTR::null();
    unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut v) }.is_ok() && !take(v).is_empty()
}
pub fn ready() -> bool {
    if installed() { return true }
    let q = Soru { kind: Tur::Uyari, message: "MED-PDF için Microsoft WebView2 gerekiyor".into(), detail: "Bu bilgisayarda Windows’un WebView2 bileşeni yok. İstersen MED-PDF onu Microsoft’tan indirip kurar ve sonra açılır.".into(), buttons: &["İndir ve kur", "Kapat"], default: 0, cancel: 1 };
    if ask(0, &q) != 0 { return false }
    if webview2().is_some_and(|s| s) && installed() { return true }
    let q = Soru { kind: Tur::Uyari, message: "WebView2 kurulamadı".into(), detail: "İnternet bağlantını denetle ya da Microsoft’un sayfasından elle kur, sonra MED-PDF’i yeniden aç.".into(), buttons: &["İndirme sayfasını aç", "Kapat"], default: 0, cancel: 1 };
    if ask(0, &q) == 0 { let _ = open::that_detached("https://developer.microsoft.com/microsoft-edge/webview2/"); }
    false
}
const WEBVIEW2: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
/// Microsoft'un küçük kurucusunu indirip çalıştırır; ilerlemeyi kendi penceresinde gösterir.
fn webview2() -> Option<bool> {
    let b = cekirdek::guncelle::agent(WEBVIEW2).get(WEBVIEW2).config().https_only(true).build().call().ok()?.into_body().into_with_config().limit(64 << 20).read_to_vec().ok()?;
    if !b.starts_with(b"MZ") { return None }
    let dir = std::env::temp_dir().join(format!("medpdf-web-{}", cekirdek::dosya::uuid()));
    std::fs::create_dir_all(&dir).ok()?;
    let exe = dir.join("MicrosoftEdgeWebview2Setup.exe");
    let r = std::fs::write(&exe, b).ok().and_then(|_| std::process::Command::new(&exe).arg("/install").status().ok()).map(|s| s.success());
    let _ = std::fs::remove_dir_all(dir);
    r
}
pub fn show_in_folder(p: &Path) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", p.display())).spawn();
}
fn take(s: PWSTR) -> String { let r = unsafe { s.to_string() }.unwrap_or_default(); unsafe { CoTaskMemFree(Some(s.0 as _)) }; r }

/// Ana pencereye: bırakılan dosyaların yolu, sayfa süreci çökerse yeniden yükleme, yazı alanı menüsünün sadeleştirilmesi.
pub fn attach(w: &WebviewWindow) {
    let me = w.clone();
    let _ = w.with_webview(move |v| {
        let _ = (|| -> Win<()> { unsafe {
            let v = v.controller().CoreWebView2()?;
            // Tarayıcının kendi kısayolları (yeniden yükle, bul, yazdır, yakınlaştır) uygulamanınkilerle karışmasın.
            v.Settings()?.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
            let mut t = 0;
            let win = me.clone();
            v.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                let mut s = PWSTR::null();
                a.TryGetWebMessageAsString(&mut s)?;
                let Some(id) = take(s).strip_prefix("medpdf-dosya:").and_then(|n| n.parse::<u64>().ok()) else { return Ok(()) };
                let l = a.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
                let mut n = 0;
                l.Count(&mut n)?;
                let mut paths = vec![];
                for i in 0..n { if let Ok(f) = l.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()) { let mut p = PWSTR::null(); if f.Path(&mut p).is_ok() { paths.push(take(p)) } } }
                let _ = win.eval(format!("window.__medpdfOlay('dosya',{})", json!({ "id": id, "paths": paths })));
                Ok(())
            })), &mut t)?;
            // Belgeler çekirdekte durur; sayfa yeniden yüklenince geri gelir.
            v.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(|v, a| {
                let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let (Some(v), Some(a)) = (v, a) { a.ProcessFailedKind(&mut k)?; if k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED { v.Reload()? } }
                Ok(())
            })), &mut t)?;
            v.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(&ContextMenuRequestedEventHandler::create(Box::new(|_, a| {
                let Some(a) = a else { return Ok(()) };
                let l = a.MenuItems()?;
                let mut n = 0;
                l.Count(&mut n)?;
                for i in (0..n).rev() {
                    let mut s = PWSTR::null();
                    l.GetValueAtIndex(i)?.Name(&mut s)?;
                    let name = take(s);
                    if !(name.starts_with("spell") || name == "addToDictionary" || ["cut", "copy", "paste", "selectAll", "undo", "redo"].contains(&&name[..])) { l.RemoveValueAtIndex(i)? }
                }
                Ok(())
            })), &mut t)?;
            Ok(())
        } })();
    });
}

/// Sonuç gelene dek bu iş parçacığının iletilerini işler; süre dolarsa boş döner.
fn pump<T>(rx: &Receiver<T>, end: Instant) -> Option<T> {
    let mut m = MSG::default();
    loop {
        if let Ok(v) = rx.try_recv() { return Some(v) }
        if Instant::now() > end { return None }
        unsafe { while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() { let _ = TranslateMessage(&m); DispatchMessageW(&m); } MsgWaitForMultipleObjects(None, false, 20, QS_ALLINPUT); }
    }
}
fn soon(s: u64) -> Instant { Instant::now() + Duration::from_secs(s) }
fn script(v: &ICoreWebView2, js: &str) -> String {
    let (tx, rx) = channel();
    let _ = unsafe { v.ExecuteScript(&HSTRING::from(js), &ExecuteScriptCompletedHandler::create(Box::new(move |_, r| { let _ = tx.send(r); Ok(()) }))) };
    pump(&rx, soon(10)).unwrap_or_default()
}
fn devtools(v: &ICoreWebView2, method: &str, how: serde_json::Value, wait: u64) -> Option<serde_json::Value> {
    let (tx, rx) = channel();
    unsafe { v.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(how.to_string()), &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, r| { let _ = tx.send(r); Ok(()) }))) }.ok()?;
    pump(&rx, soon(wait)).and_then(|s| serde_json::from_str(&s).ok())
}
/// Tarayıcının hata kodunun sade karşılığı.
fn reason(why: COREWEBVIEW2_WEB_ERROR_STATUS, http: i32) -> String {
    match why.0 { 1..=5 => adres::SERTIFIKA, 6 | 8..=12 => adres::BAGLANTI, 7 => adres::SURE, 13 => adres::YOK, 15 => adres::DONGU, _ if http != 0 => return adres::empty_page(http), _ => adres::GENEL }.into()
}
/// Sayfa; oturumu, izinleri ve uygulamaya erişimi olmayan, kendi geçici verisiyle çalışan gizli bir tarayıcıda açılır.
pub fn web_pdf(t: &Hedef, o: WebSecenek) -> Sonuc<Vec<u8>> {
    let dir = std::env::temp_dir().join(format!("medpdf-web-{}", cekirdek::dosya::uuid()));
    let (url, local) = match t { Hedef::Adres(u) => (u.clone(), None), Hedef::Dosya(p) => (tauri::Url::from_file_path(p).map_err(|_| "Dosya bulunamadı. Taşınmış ya da silinmiş olabilir.")?.to_string(), Some(())) };
    let d = dir.clone();
    // Tarayıcının iletileri kendi iş parçacığında döner; uygulamanın penceresi beklemez.
    let r = std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let r = render(&d, &url, local.is_some(), o);
        CoUninitialize();
        r
    }).join().unwrap_or_else(|_| hata("Sayfa PDF’e çevrilemedi."));
    // Tarayıcı süreci klasörü birkaç saniye daha tutar.
    std::thread::spawn(move || for _ in 0..40 { if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() { break } std::thread::sleep(Duration::from_millis(500)) });
    r
}
struct Kapat(ICoreWebView2Controller);
impl Drop for Kapat { fn drop(&mut self) { let _ = unsafe { self.0.Close() }; } }
/// Yerel sayfanın okuyabileceği adres mi. Başka bir bilgisayarın paylaşımına da bağlanamaz; bağlantı kurmak bile oturum bilgisini sızdırabilir.
fn near(u: &str, home: &str) -> bool {
    let low = u.to_ascii_lowercase();
    if low.starts_with("data:") || low.starts_with("blob:") { return true }
    // Ayrıştırıcı fazla eğik çizgiyi yutar; tarayıcı ise onu sunucu adı sayar.
    if low.replace('\\', "/").starts_with("file:////") { return false }
    let Ok(p) = tauri::Url::parse(u) else { return false };
    let path = p.path().to_ascii_lowercase();
    p.scheme() == "file" && p.host_str().unwrap_or("") == home && !["//", "/%2f", "/%5c", "/\\"].iter().any(|b| path.starts_with(b))
}
fn render(dir: &Path, url: &str, local: bool, o: WebSecenek) -> Sonuc<Vec<u8>> {
    let broken = || cekirdek::ileti::Hata::from("Sayfa PDF’e çevrilemedi. Windows’un WebView2 bileşeni yanıt vermedi.");
    unsafe {
        let (tx, rx) = channel();
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &HSTRING::from(dir.as_os_str()), None, &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |_, e| { let _ = tx.send(e); Ok(()) }))).map_err(|_| broken())?;
        let env = pump(&rx, soon(30)).flatten().ok_or_else(|| broken())?;
        let (tx, rx) = channel();
        env.CreateCoreWebView2Controller(HWND_MESSAGE, &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |_, c| { let _ = tx.send(c); Ok(()) }))).map_err(|_| broken())?;
        let c = Kapat(pump(&rx, soon(30)).flatten().ok_or_else(|| broken())?);
        let v = c.0.CoreWebView2().map_err(|_| broken())?;
        let home = tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
        let (ntx, nrx) = channel::<(COREWEBVIEW2_WEB_ERROR_STATUS, i32)>();
        let (dtx, drx) = channel::<String>();
        let set = || -> Win<()> {
            c.0.SetBounds(RECT { left: 0, top: 0, right: 1100, bottom: 1500 })?;
            let s = v.Settings()?;
            s.SetIsScriptEnabled(!local)?;
            s.SetAreDefaultScriptDialogsEnabled(false)?;
            s.SetIsWebMessageEnabled(false)?;
            let mut t = 0;
            v.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)))), &mut t)?;
            v.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetHandled(true)))), &mut t)?;
            v.cast::<ICoreWebView2_4>()?.add_DownloadStarting(&DownloadStartingEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                a.SetCancel(true)?;
                let mut s = PWSTR::null();
                a.DownloadOperation()?.MimeType(&mut s)?;
                let _ = dtx.send(take(s));
                Ok(())
            })), &mut t)?;
            // Kullanıcı adı ve parola sorulmaz; sunucunun kendi "izin yok" sayfası görünür.
            v.cast::<ICoreWebView2_10>()?.add_BasicAuthenticationRequested(&BasicAuthenticationRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetCancel(true)))), &mut t)?;
            let _ = v.cast::<ICoreWebView2_8>().and_then(|v| v.SetIsMuted(true));
            // İnternetteki sayfa yerel dosya okuyamaz; yerel dosya da internete bilgi gönderemez.
            v.AddWebResourceRequestedFilter(&HSTRING::from("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
            let e = env.clone();
            let home = home.clone();
            v.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                let mut s = PWSTR::null();
                a.Request()?.Uri(&mut s)?;
                let u = take(s);
                let ok = if local { near(&u, &home) } else { let l = u.to_ascii_lowercase(); ["http:", "https:", "ws:", "wss:", "data:", "blob:"].iter().any(|k| l.starts_with(k)) };
                if !ok { a.SetResponse(&e.CreateWebResourceResponse(None, 403, &HSTRING::from("Kapali"), &HSTRING::new())?)? }
                Ok(())
            })), &mut t)?;
            let nav = ntx.clone();
            v.add_NavigationCompleted(&NavigationCompletedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                let (mut why, mut http) = (COREWEBVIEW2_WEB_ERROR_STATUS::default(), 0);
                a.WebErrorStatus(&mut why)?;
                a.cast::<ICoreWebView2NavigationCompletedEventArgs2>()?.HttpStatusCode(&mut http)?;
                let _ = nav.send((why, http));
                Ok(())
            })), &mut t)?;
            v.Navigate(&HSTRING::from(url))
        };
        set().map_err(|_| broken())?;
        let Some(mut last) = pump(&nrx, soon(45)) else { return hata("Sayfa 45 saniyede açılmadı. Biraz sonra yeniden dene.") };
        let mut tall = 0.0;
        if !local {
            // Aşağı indikçe yüklenen resimler de gelsin.
            let scroll = "window.__bitti=0;(async()=>{const e=Date.now()+6000;for(let y=0;y<document.documentElement.scrollHeight&&Date.now()<e;y+=900){scrollTo(0,y);await new Promise(r=>setTimeout(r,90))}scrollTo(0,0);window.__bitti=1})()";
            script(&v, scroll);
            let end = soon(9);
            loop {
                let at = script(&v, "window.__bitti");
                if at == "1" || Instant::now() >= end { break }
                // Sayfa bu arada yenisiyle değiştiyse (giriş isteyen site, kendini yönlendiren sayfa) baştan inilir.
                if at != "0" { script(&v, scroll); }
                pump::<()>(&channel().1, Instant::now() + Duration::from_millis(100));
            }
            pump::<()>(&channel().1, Instant::now() + Duration::from_millis(500));
        }
        while let Ok(n) = nrx.try_recv() { last = n }
        // Sunucunun "bulunamadı" sayfası da bir sayfadır; tarayıcının kendi hata sayfası değildir.
        let page = devtools(&v, "Page.getFrameTree", json!({}), 10).ok_or_else(|| broken())?["frameTree"]["frame"].take();
        if page["unreachableUrl"].is_string() { return hata(reason(last.0, last.1)) }
        let mut at = PWSTR::null();
        let _ = v.Source(&mut at);
        let (at, blank) = (take(at), matches!(page["url"].as_str(), None | Some("" | ":" | "about:blank")));
        let file = drx.try_iter().last();
        if !local && (page["mimeType"] == "application/pdf" || blank && file.as_deref() == Some("application/pdf")) {
            return match adres::fetch(if blank { url } else { &at })? { Yanit::Pdf(b) => Ok(b), _ => hata("Bu adresteki PDF indirilemedi. Tarayıcınla indirip MED-PDF’te aç.") }
        }
        if blank { return hata(if file.is_some() { adres::INDIRME.into() } else { adres::empty_page(last.1) }) }
        if o.whole {
            // Yükseklik, basılacak genişlikte ve pencerenin boyundan bağımsız ölçülür; altta boşluk kalmaz.
            devtools(&v, "Emulation.setEmulatedMedia", json!({ "media": "print" }), 10);
            devtools(&v, "Emulation.setDeviceMetricsOverride", json!({ "width": 1023, "height": 100, "deviceScaleFactor": 1, "mobile": false }), 10);
            pump::<()>(&channel().1, Instant::now() + Duration::from_millis(300));
            tall = script(&v, "document.documentElement.scrollHeight").parse().unwrap_or(0.0)
        }
        let (w, h) = if tall > 0.0 { (11.46, f64::min(200.0, (tall + 4.0) / 96.0 + 0.8)) } else { (8.27, 11.69) };
        let how = json!({ "landscape": o.landscape, "printBackground": o.background, "marginTop": 0.4, "marginBottom": 0.4, "marginLeft": 0.4, "marginRight": 0.4, "paperWidth": w, "paperHeight": h, "generateTaggedPDF": true, "generateDocumentOutline": true });
        let r = devtools(&v, "Page.printToPDF", how, 120).ok_or("Sayfa PDF’e çevrilemedi.")?;
        cekirdek::ileti::from_base64(r["data"].as_str().unwrap_or("")).filter(|b| !b.is_empty()).ok_or_else(|| "Sayfa PDF’e çevrilemedi.".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_pages_stay_local() {
        assert!(near("file:///C:/a/b.png", "") && near("data:image/png;base64,AA", ""));
        for u in ["https://a.b/x", "file://sunucu/pay/x.png", "file:////sunucu/x", "file:///%5C%5Csunucu/x", "ws://a", "C:/x"] { assert!(!near(u, ""), "{u}") }
    }
}
