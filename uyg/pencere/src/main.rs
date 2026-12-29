#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Uygulamanın penceresi. Belgeler ve bütün mantık `cekirdek`te durur; burada yalnızca pencere, menü, sorular ve istek köprüsü vardır.
#[cfg(feature = "sinama")]
mod deneme;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
mod pencere;
#[cfg(not(windows))]
mod web;
#[cfg(windows)]
mod win;

use cekirdek::belge::with_ticket;
use cekirdek::ileti::{encode, read};
use cekirdek::surec::Ortam;
use cekirdek::uygulama::{Uygulama, pdf_args, platform};
use pencere::Pencerem;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::{Arc, OnceLock};
use tauri::ipc::{Invoke, InvokeBody, Response};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent, window::Color};

pub static APP: OnceLock<Arc<Uygulama>> = OnceLock::new();
fn app() -> &'static Arc<Uygulama> { APP.get().expect("uygulama") }
pub const ANA: &str = "ana";

/// Arayüzden gelen istek. Yalnızca kendi penceremizden kabul edilir; sıra geldiği anda alınır, iş ayrı iş parçacığında yapılır.
fn handle(invoke: Invoke) -> bool {
    let (m, resolver) = (invoke.message, invoke.resolver);
    if m.command() != "cagir" || m.webview_ref().label() != ANA { return false }
    let channel = m.headers().get("kanal").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let InvokeBody::Raw(body) = m.payload() else { resolver.reject("Geçersiz işlem."); return true };
    if m.webview_ref().app_handle().try_state::<Arc<Pencerem>>().is_none() || APP.get().is_none() { resolver.reject("Hazır değil."); return true }
    run(m.webview_ref().app_handle(), channel, body, move |b| resolver.resolve(Response::new(b)));
    true
}
/// İsteği yapar; yanıt ikili iletidir.
fn run(h: &AppHandle, channel: String, body: &[u8], done: impl FnOnce(Vec<u8>) + Send + 'static) {
    let args = read(&mut &body[..]).unwrap_or_default();
    let ticket = app().ticket(&channel, &args.v);
    let window = h.state::<Arc<Pencerem>>().inner().clone();
    let go = move || {
        let r = with_ticket(ticket, || match window.own(&channel, &args) { Some(r) => r, None => app().call(&channel, &args) });
        done(encode(&match r { Ok(v) => cekirdek::nesne!{ "value": v }, Err(e) => cekirdek::nesne!{ "error": e.message } }));
    };
    if std::thread::Builder::new().spawn(go).is_err() { eprintln!("İş parçacığı açılamadı") }
}
/// Çekirdeğin kullandığı yollar. Motor ve kitaplığı uygulamanın yanında durur.
fn paths(h: &AppHandle) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
    let exe = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)).unwrap_or_default();
    // Linux paketinde parçalar uygulamanın yanındaki klasördedir; Tauri'nin varsaydığı yer kullanılmaz.
    let res = if cfg!(target_os = "linux") { exe.join("kaynak") } else { h.path().resource_dir().unwrap_or_else(|_| exe.clone()) };
    let motor = exe.join(if cfg!(windows) { "medpdf-motor.exe" } else { "medpdf-motor" });
    let lib = res.join(if cfg!(windows) { "embedpdf.dll" } else if cfg!(target_os = "macos") { "libembedpdf.dylib" } else { "libembedpdf.so" });
    #[cfg(feature = "sinama")]
    if let Some((m, l)) = std::env::var("MEDPDF_MOTOR").ok().and_then(|v| v.split_once('|').map(|(a, b)| (PathBuf::from(a), PathBuf::from(b)))) { return (m, l, data(h), std::env::var_os("MEDPDF_KAYNAK").map_or(res, PathBuf::from)) }
    (motor, lib, data(h), res)
}
fn data(h: &AppHandle) -> PathBuf {
    #[cfg(feature = "sinama")]
    if let Some(d) = std::env::var_os("MEDPDF_TEST_DIR") { return d.into() }
    h.path().config_dir().unwrap_or_default().join(h.config().product_name.as_deref().unwrap_or("MED-PDF"))
}
/// Linux'ta ortak geçici klasörü öteki kullanıcılar da görür; belge kopyaları kullanıcının kendi klasöründe, yalnız ona açık durur.
#[cfg(target_os = "linux")]
fn gecici(veri: &Path) -> PathBuf {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let d = veri.join("gecici");
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&d);
    let _ = std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o700));
    d
}
#[cfg(not(target_os = "linux"))]
fn gecici(_: &Path) -> PathBuf { std::env::temp_dir() }
fn frame(light: bool) -> Color { if light { Color(0xff, 0xff, 0xff, 255) } else { Color(0x25, 0x29, 0x2a, 255) } }

fn setup(h: &AppHandle) -> tauri::Result<()> {
    let (motor, lib, veri, kaynak) = paths(h);
    if std::env::var_os("MEDPDF_DIL").is_none() { unsafe { std::env::set_var("MEDPDF_DIL", kaynak.join("dil")) } }
    let light = std::fs::read_to_string(veri.join("tema.txt")).is_ok_and(|t| t == "light");
    #[allow(unused_mut)]
    let mut args = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --lang=tr".to_string();
    #[cfg(feature = "sinama")]
    if let Ok(p) = std::env::var("MEDPDF_TEST_PORT") { args += &format!(" --remote-debugging-port={p}") }
    let w = Arc::new(Pencerem::new(h.clone(), #[cfg(windows)] pencere::Gizli { veri: veri.clone(), args: args.clone(), ..Default::default() }, light));
    let deneme = cfg!(feature = "sinama") && std::env::var_os("MEDPDF_TEST_DIR").is_some();
    let ort = Ortam::new(motor, lib, veri.clone(), gecici(&veri), kaynak, &h.package_info().version.to_string(), deneme, w.clone());
    let a = Uygulama::new(ort);
    #[allow(unused_mut)]
    let mut asked = pdf_args(std::env::args().skip(1), &std::env::current_dir().unwrap_or_default());
    #[cfg(target_os = "macos")]
    asked.extend(mac::take_early());
    // Dosyayla açılmadıysa; geri gelen oturum sayılmaz.
    let idle = asked.is_empty();
    a.open_from_system(asked);
    let _ = APP.set(a.clone());
    h.manage(w.clone());
    #[cfg(target_os = "macos")]
    { mac::menu(h)?; mac::watch_quit(h); }
    // Eski sürümün seçimleri bir kez aktarılır; sayfa açılana kadar aktarılmış sayılmaz.
    let script = include_str!("kopru.js").replace("%PLATFORM%", platform()).replace("/*SINAMA*/", if deneme { "window.__medpdfCagir = call" } else { "" });
    let moved = veri.join(cekirdek::eski::GECTI);
    let first = !moved.exists();
    let old = if first { cekirdek::eski::choices(&veri, &gecici(&veri)) } else { Default::default() };
    let carry = if old.is_empty() { String::new() } else { format!("if(window.top===window&&!localStorage.getItem('gecis')){{for(const [k,v] of Object.entries({}))localStorage.setItem(k,v);localStorage.setItem('gecis','1')}}", serde_json::Value::Object(old)) };
    #[allow(unused_mut)]
    let mut url = WebviewUrl::default();
    #[cfg(feature = "sinama")]
    { deneme::listen(h, format!("{carry}\n{script}")); if deneme::outside() { url = WebviewUrl::External("about:blank".parse().unwrap()) } }
    #[allow(unused_mut)]
    let mut b = WebviewWindowBuilder::new(h, ANA, url).title(h.config().product_name.clone().unwrap_or_default()).inner_size(1280.0, 860.0).min_inner_size(720.0, 480.0).center().prevent_overflow()
        .background_color(frame(light)).initialization_script(carry).initialization_script(script).data_directory(veri.join("webview")).additional_browser_args(&args)
        .general_autofill_enabled(false).devtools(cfg!(debug_assertions)).focused(!deneme)
        // Arayüz kendi sayfasından başka yere gidemez, yeni pencere açamaz, dosya indiremez.
        .on_navigation(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost") || cfg!(feature = "sinama") && u.scheme() == "about").on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny).on_download(|_, _| false)
        .on_page_load(move |_, p| match p.event() { tauri::webview::PageLoadEvent::Started => app().reloaded(), _ => if first { let _ = std::fs::write(&moved, ""); } });
    #[cfg(target_os = "macos")]
    { b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true); }
    #[cfg(not(target_os = "macos"))]
    { b = b.decorations(false).shadow(true); }
    // Windows'ta sayfa içi sürükleme (sayfa sıralama) ancak pencerenin kendi dosya bırakma işi kapalıyken çalışır.
    #[cfg(windows)]
    { b = b.disable_drag_drop_handler(); }
    let win = b.build()?;
    #[cfg(windows)]
    win::attach(&win);
    #[cfg(target_os = "linux")]
    linux::spelling(&win);
    a.start();
    #[cfg(target_os = "macos")]
    if idle { let (h, v) = (h.clone(), veri); std::thread::spawn(move || mac::offer_move(&h, &v)); }
    let _ = (idle, &win);
    Ok(())
}
fn on_window(w: &tauri::Window, e: &WindowEvent) {
    if w.label() != ANA { return }
    let p = w.state::<Arc<Pencerem>>().inner().clone();
    match e {
        WindowEvent::CloseRequested { api, .. } if !p.quitting.load(SeqCst) => {
            api.prevent_close();
            std::thread::spawn(move || if app().close_all() { p.leave() });
        }
        WindowEvent::Resized(_) => p.resized(),
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => app().open_from_system(paths.clone()),
        _ => {}
    }
}
fn main() {
    #[cfg(windows)]
    if !win::ready() { return }
    let single = tauri_plugin_single_instance::init(|h: &AppHandle, args: Vec<String>, cwd: String| {
        if let Some(w) = h.get_webview_window(ANA) { let _ = w.unminimize(); let _ = w.set_focus(); }
        if let Some(a) = APP.get() { a.open_from_system(pdf_args(args.into_iter().skip(1), Path::new(&cwd))) }
    });
    let mut b = tauri::Builder::default();
    if !(cfg!(feature = "sinama") && std::env::var_os("MEDPDF_TEST_DIR").is_some()) { b = b.plugin(single) }
    #[cfg(not(windows))]
    { b = b.register_uri_scheme_protocol(web::SEMA, |c, r| if c.webview_label().starts_with(web::YEREL) { web::file(r.uri()) } else { tauri::http::Response::builder().status(403).body(vec![]).unwrap() }) }
    let h = b.invoke_handler(handle).on_window_event(on_window)
        .setup(|a| { setup(a.handle())?; Ok(()) });
    // Yazdırma yardımcısı açılamazsa sayfaların dizildiği gizli pencere.
    #[cfg(windows)]
    let h = h.register_asynchronous_uri_scheme_protocol("medpdf-print", |c, r, out| { let p = c.app_handle().state::<Arc<Pencerem>>().inner().clone(); std::thread::spawn(move || out.respond(p.print_page(r.uri().path()))); });
    let h = h.build(tauri::generate_context!()).expect("pencere açılamadı");
    h.run(|h, e| match e {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => { if let Some(a) = APP.get() { a.open_from_system(urls.iter().filter_map(|u| u.to_file_path().ok()).collect()) } else { mac::early(urls.iter().filter_map(|u| u.to_file_path().ok()).collect()) } }
        RunEvent::Exit => {
            let Some(a) = APP.get() else { return };
            a.ort.cancel();
            a.exit();
            // İnmiş güncelleme, kullanıcı uygulamayı kapatınca sessizce kurulur. Bilgisayar kapanırken ya da oturum biterken kurulmaz; yarıda kalırdı.
            if h.state::<Arc<Pencerem>>().quitting.load(SeqCst) && a.tercih.on("autoUpdate") && !a.guncel.started() { let _ = a.guncel.install(true); }
        }
        _ => {}
    });
}
