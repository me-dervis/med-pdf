//! Çekirdeğin pencereden istedikleri, Tauri ile.
use crate::{ANA, frame};
use cekirdek::belge::Belge;
use cekirdek::ileti::{Bayt, Deger, Sonuc, hata};
use cekirdek::pencere::{Hedef, Pano, Pencere, Secim, Soru, WebSecenek};
use cekirdek::yazdir::page_jpeg;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};

type Bekleyen = (Bayt, Sender<Option<Vec<u8>>>);
/// Yazdırma penceresinin sayfaları: belge ve hazırlanamayan sayfa oldu mu.
type Yazdirilan = (Arc<Belge>, bool);
pub struct Pencerem { pub h: AppHandle, veri: PathBuf, args: String, pub light: AtomicBool, pub quitting: AtomicBool, full: AtomicBool, big: AtomicBool, resim: Mutex<HashMap<u64, Bekleyen>>, sayac: AtomicU64, yazdir: Mutex<Option<Yazdirilan>> }
impl Pencerem {
    pub fn new(h: AppHandle, veri: PathBuf, args: String, light: bool) -> Pencerem { Pencerem { h, veri, args, light: light.into(), quitting: false.into(), full: false.into(), big: false.into(), resim: Mutex::default(), sayac: 1.into(), yazdir: Mutex::default() } }
    pub fn win(&self) -> Option<WebviewWindow> { self.h.get_webview_window(ANA) }
    /// Pencere kitinin ana iş parçacığında çalışması gereken işler.
    fn main<T: Send + 'static>(&self, f: impl FnOnce() -> T + Send + 'static) -> Option<T> { let (tx, rx) = channel(); self.h.run_on_main_thread(move || { let _ = tx.send(f()); }).ok()?; rx.recv().ok() }
    /// Kapanış onaylandı: pencere yok edilir, uygulama çıkar.
    pub fn leave(&self) { self.quitting.store(true, SeqCst); if let Some(w) = self.win() { let _ = w.destroy(); } self.h.exit(0) }
    pub fn resized(&self) {
        let Some(w) = self.win() else { return };
        let big = w.is_maximized().unwrap_or(false);
        if self.big.swap(big, SeqCst) != big { self.send("buyuk", &json!(big)) }
        if self.full.load(SeqCst) && !w.is_fullscreen().unwrap_or(true) { self.full.store(false, SeqCst); self.send("command", &json!("leavePresent")) }
    }
    /// Yalnızca pencereyi ilgilendiren istekler.
    pub fn own(&self, channel: &str, a: &Deger) -> Option<Sonuc<Deger>> {
        let w = self.win()?;
        let id = || a.v[0].as_u64().unwrap_or(0);
        match channel {
            "window:min" => { let _ = w.minimize(); }
            "window:max" => { let _ = if w.is_maximized().unwrap_or(false) { w.unmaximize() } else { w.maximize() }; }
            "window:drag" => { let _ = w.start_dragging(); }
            "resim:al" => return Some(self.resim.lock().unwrap().get(&id()).map(|r| r.0.clone().into()).ok_or_else(|| "Resim yok.".into())),
            "resim:ver" => if let Some((_, tx)) = self.resim.lock().unwrap().remove(&id()) { let _ = tx.send(a.at(1).bytes().ok().map(|b| b.to_vec())); },
            #[cfg(feature = "sinama")]
            c if c.starts_with("deneme:") => return Some(crate::deneme::own(self, c, a)),
            _ => return None
        }
        Some(Ok(Deger::default()))
    }
    /// Gizli yazdırma penceresinin sayfaları (Windows yardımcısı yokken ve diğer sistemlerde).
    pub fn print_page(&self, path: &str) -> tauri::http::Response<Vec<u8>> {
        let answer = |code: u16, kind: &str, b: Vec<u8>| tauri::http::Response::builder().status(code).header("content-type", kind).body(b).unwrap();
        let Some((d, _)) = self.yazdir.lock().unwrap().clone() else { return answer(404, "text/plain", vec![]) };
        let Ok(n) = path.trim_start_matches('/').parse::<usize>() else {
            let pages = d.pages();
            let css: String = pages.iter().enumerate().map(|(i, p)| format!("@page p{i}{{size:{}pt {}pt;margin:0}}#p{i}{{page:p{i};width:{}pt;height:{}pt}}", p.width, p.height, p.width, p.height - 0.5)).collect();
            let body: String = (0..pages.len()).map(|i| format!("<div id=\"p{i}\"><img src=\"/{i}\"></div>")).collect();
            return answer(200, "text/html; charset=utf-8", format!("<!doctype html><meta charset=\"utf-8\"><style>body{{margin:0}}div{{break-after:page;overflow:hidden}}div:last-child{{break-after:auto}}img{{width:100%;height:100%;display:block}}{css}</style>{body}").into_bytes())
        };
        match page_jpeg(&d, n, 200.0) { Ok(b) => answer(200, "image/jpeg", b), Err(_) => { if let Some(y) = &mut *self.yazdir.lock().unwrap() { y.1 = true } answer(500, "text/plain", vec![]) } }
    }
    /// Sayfalar gizli bir pencereye dizilir; biri bile hazırlanamazsa yazdırılmaz.
    pub fn prepare(&self, d: &Arc<Belge>) -> Sonuc<WebviewWindow> {
        { let mut y = self.yazdir.lock().unwrap(); if y.is_some() { return hata("Başka bir yazdırma sürüyor.") } *y = Some((d.clone(), false)) }
        for (l, w) in self.h.webview_windows() { if l != ANA { let _ = w.destroy(); } }
        let (tx, rx) = channel();
        let url = if cfg!(windows) { "http://medpdf-print.localhost/" } else { "medpdf-print://localhost/" };
        let made = tauri::WebviewWindowBuilder::new(&self.h, format!("yazdir-{}", self.sayac.fetch_add(1, SeqCst)), tauri::WebviewUrl::CustomProtocol(url.parse().unwrap())).visible(false).focused(false).disable_javascript()
            .data_directory(self.veri.join("webview")).additional_browser_args(&self.args).on_page_load(move |_, p| if p.event() == tauri::webview::PageLoadEvent::Finished { let _ = tx.send(()); }).build();
        let r = made.map_err(|_| "Yazdırma penceresi açılamadı.".into()).and_then(|w| {
            let loaded = rx.recv_timeout(Duration::from_secs(600)).is_ok();
            if loaded && self.yazdir.lock().unwrap().as_ref().is_some_and(|y| !y.1) { return Ok(w) }
            let _ = w.destroy();
            hata("Bazı sayfalar yazdırmaya hazırlanamadı; boş sayfa çıkmasın diye yazdırma durduruldu.")
        });
        self.yazdir.lock().unwrap().take();
        r
    }
    fn dialog(&self, title: &str, filter: Option<(&str, Vec<String>)>) -> rfd::AsyncFileDialog {
        let mut d = rfd::AsyncFileDialog::new();
        if let Some(w) = self.win() { d = d.set_parent(&w) }
        if !title.is_empty() { d = d.set_title(title) }
        if let Some((n, l)) = filter { d = d.add_filter(n, &l) }
        d
    }
}
fn wait<T: Default>(rx: Option<Receiver<T>>) -> T { rx.and_then(|r| r.recv().ok()).unwrap_or_default() }
/// Pencere ana iş parçacığında açılır, yanıtı burada beklenir.
macro_rules! dialog { ($me:ident, $d:ident => $run:expr) => {{
    let (tx, rx) = channel();
    let $d = $d;
    let _ = $me.h.run_on_main_thread(move || { let f = $run; std::thread::spawn(move || { let _ = tx.send(tauri::async_runtime::block_on(f)); }); });
    wait(Some(rx))
}} }
#[cfg(not(feature = "sinama"))]
mod deneme { pub fn send(_: &str, _: &serde_json::Value) -> bool { false } pub fn ask<T>(_: &str, _: serde_json::Value) -> Option<T> { None } }
#[cfg(feature = "sinama")]
use crate::deneme;

impl Pencere for Pencerem {
    fn ask(&self, q: &Soru) -> usize {
        if let Some(n) = deneme::ask::<usize>("box", json!({ "message": q.message, "detail": q.detail, "buttons": q.buttons, "cancelId": q.cancel })) { return n }
        #[cfg(windows)]
        return crate::win::ask(self.handle(), q);
        #[cfg(not(windows))]
        {
            use rfd::{MessageButtons as B, MessageDialogResult as R, MessageLevel as L};
            let b: Vec<String> = q.buttons.iter().map(|s| s.to_string()).collect();
            let mut d = rfd::AsyncMessageDialog::new().set_title(&q.message).set_description(&q.detail).set_level(if q.kind == cekirdek::pencere::Tur::Uyari { L::Warning } else { L::Info })
                .set_buttons(match &b[..] { [a] => B::OkCustom(a.clone()), [a, c] => B::OkCancelCustom(a.clone(), c.clone()), [a, c, e, ..] => B::YesNoCancelCustom(a.clone(), c.clone(), e.clone()), [] => B::Ok });
            if let Some(w) = self.win() { d = d.set_parent(&w) }
            let r: R = { let (tx, rx) = channel(); let _ = self.h.run_on_main_thread(move || { let f = d.show(); std::thread::spawn(move || { let _ = tx.send(tauri::async_runtime::block_on(f)); }); }); rx.recv().unwrap_or(R::Cancel) };
            match r { R::Custom(s) => b.iter().position(|x| *x == s).unwrap_or(q.cancel), R::Ok | R::Yes => 0, _ => q.cancel }
        }
    }
    fn pick(&self, s: &Secim) -> Vec<PathBuf> {
        if let Some(l) = deneme::ask("open", json!({ "title": s.title, "many": s.many, "folder": s.folder })) { return l }
        let d = self.dialog(s.title, s.filter.clone());
        let paths = |l: Vec<rfd::FileHandle>| l.into_iter().map(|f| f.path().to_path_buf()).collect();
        if s.many { return paths(dialog!(self, d => d.pick_files()).unwrap_or_default()) }
        let one: Option<rfd::FileHandle> = if s.folder { dialog!(self, d => d.pick_folder()) } else { dialog!(self, d => d.pick_file()) };
        paths(one.into_iter().collect())
    }
    fn save(&self, suggested: &str, filter: Option<(&str, &str)>) -> Option<PathBuf> {
        if let Some(l) = deneme::ask::<Vec<PathBuf>>("save", json!({ "defaultPath": suggested })) { return l.into_iter().next() }
        let p = Path::new(suggested);
        let mut d = self.dialog("", filter.map(|(n, e)| (n, vec![e.into()]))).set_file_name(p.file_name().unwrap_or_default().to_string_lossy());
        if let Some(f) = p.parent().filter(|f| f.is_dir()) { d = d.set_directory(f) }
        dialog!(self, d => d.save_file()).map(|f: rfd::FileHandle| f.path().to_path_buf())
    }
    fn send(&self, channel: &str, v: &Value) { if deneme::send(channel, v) { return } if let Some(w) = self.win() { let _ = w.eval(format!("window.__medpdfOlay?.({},{v})", json!(channel))); } }
    fn open_path(&self, p: &Path) -> bool { deneme::ask::<bool>("openPath", json!({ "path": p })).unwrap_or_else(|| open::that_detached(p).is_ok()) }
    fn open_url(&self, url: &str) -> bool { deneme::ask::<bool>("openExternal", json!({ "url": url })).unwrap_or_else(|| open::that_detached(url).is_ok()) }
    fn show_in_folder(&self, p: &Path) {
        #[cfg(windows)]
        crate::win::show_in_folder(p);
        #[cfg(target_os = "macos")]
        let _ = std::process::Command::new("open").arg("-R").arg(p).spawn();
        #[cfg(target_os = "linux")]
        if let Some(d) = p.parent() { let _ = open::that_detached(d); }
    }
    fn clipboard(&self) -> Pano {
        if let Some(v) = deneme::ask::<Value>("clipboard", Value::Null).and_then(|v| v.as_str().map(String::from)) { return Pano::Yazi(v) }
        self.main(|| {
            let Ok(mut c) = arboard::Clipboard::new() else { return Pano::Bos };
            if let Ok(i) = c.get_image() { return Pano::Resim { w: i.width, h: i.height, rgba: i.bytes.into_owned() } }
            c.get_text().map_or(Pano::Bos, Pano::Yazi)
        }).unwrap_or(Pano::Bos)
    }
    fn copy_image(&self, w: usize, h: usize, rgba: Vec<u8>) -> Sonuc<()> {
        if deneme::ask::<bool>("copyImage", json!({ "width": w, "height": h })).is_some() { return Ok(()) }
        // Linux'ta pano, onu dolduran nesne yaşadıkça durur; bu yüzden bir iş parçacığında bekletilir.
        #[cfg(target_os = "linux")]
        { use arboard::SetExtLinux; std::thread::spawn(move || arboard::Clipboard::new().and_then(|mut c| c.set().wait().image(arboard::ImageData { width: w, height: h, bytes: rgba.into() }))); Ok(()) }
        #[cfg(not(target_os = "linux"))]
        self.main(move || arboard::Clipboard::new().and_then(|mut c| c.set_image(arboard::ImageData { width: w, height: h, bytes: rgba.into() })).is_ok()).filter(|ok| *ok).map(|_| ()).ok_or_else(|| "Görüntü panoya kopyalanamadı.".into())
    }
    fn web_pdf(&self, t: &Hedef, o: WebSecenek) -> Sonuc<Vec<u8>> {
        #[cfg(windows)]
        return crate::win::web_pdf(t, o);
        #[cfg(target_os = "macos")]
        return crate::mac::web_pdf(&self.h, t, o);
        #[cfg(target_os = "linux")]
        return crate::linux::web_pdf(&self.h, t, o);
    }
    fn print(&self, d: &Arc<Belge>) -> Sonuc<()> {
        let w = self.prepare(d)?;
        // Yazdırma penceresi açıkken sayfalar durmalı; gizli pencere bir sonraki yazdırmaya ya da çıkışa kadar kalır.
        if w.print().is_err() { let _ = w.destroy(); return hata("Yazdırılamadı. Yazıcı bağlantısını kontrol et.") }
        Ok(())
    }
    fn handle(&self) -> i64 {
        #[cfg(windows)]
        return self.win().and_then(|w| w.hwnd().ok()).map_or(0, |h| h.0 as i64);
        #[cfg(not(windows))]
        0
    }
    fn enable(&self, on: bool) { if let Some(w) = self.win() { let _ = w.set_enabled(on); if on { let _ = w.set_focus(); } } }
    fn full_screen(&self, on: bool) { if let Some(w) = self.win() { let _ = w.set_fullscreen(on); self.full.store(on, SeqCst) } }
    fn theme(&self, light: bool) { self.light.store(light, SeqCst); if let Some(w) = self.win() { let _ = w.set_background_color(Some(frame(light))); } }
    fn close(&self) { if let Some(w) = self.win() { let _ = w.close(); } }
    fn quit(&self) { let (h, me) = (self.h.clone(), &self.quitting); me.store(true, SeqCst); h.exit(0) }
    fn blur(&self) { if deneme::send("deneme:blur", &Value::Null) { std::thread::sleep(Duration::from_millis(150)); return } if let Some(w) = self.win() { let _ = w.eval("document.activeElement?.blur()"); std::thread::sleep(Duration::from_millis(80)) } }
    fn decode(&self, b: &[u8]) -> Option<Vec<u8>> {
        let id = self.sayac.fetch_add(1, SeqCst);
        let (tx, rx) = channel();
        self.resim.lock().unwrap().insert(id, (Arc::new(b.to_vec()), tx));
        self.send("resim", &json!({ "id": id }));
        let r = rx.recv_timeout(Duration::from_secs(60)).ok().flatten();
        self.resim.lock().unwrap().remove(&id);
        r
    }
}
