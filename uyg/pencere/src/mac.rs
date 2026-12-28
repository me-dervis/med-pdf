//! macOS'a özgü parçalar: sistem menüsü, Uygulamalar klasörüne taşınma ve internet sayfasını PDF'e çevirme.
use crate::pencere::Pencerem;
use crate::web::Kagit;
use cekirdek::guncelle::{bundle_version, newer};
use cekirdek::ileti::Sonuc;
use cekirdek::pencere::{Hedef, Pencere, Soru, Tur, WebSecenek};
use objc2::AnyThread;
use objc2_app_kit::{NSPaperOrientation, NSPrintInfo, NSPrintJobSavingURL, NSPrintSaveJob, NSWindow};
use objc2_foundation::{NSSize, NSString, NSURL};
use objc2_web_kit::WKWebView;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as Hazir, Submenu};
use tauri::{AppHandle, Manager};

/// Uygulama kurulmadan önce gelen "birlikte aç" dosyaları.
static ERKEN: Mutex<Vec<PathBuf>> = Mutex::new(vec![]);
pub fn early(l: Vec<PathBuf>) { ERKEN.lock().unwrap().extend(l) }
pub fn take_early() -> Vec<PathBuf> { std::mem::take(&mut *ERKEN.lock().unwrap()) }

pub fn menu(h: &AppHandle) -> tauri::Result<()> {
    let it = |id: &str, text: &str, key: &str| MenuItem::with_id(h, id, text, true, if key.is_empty() { None } else { Some(format!("CmdOrCtrl+{key}")) });
    let name = h.package_info().name.clone();
    let app = Submenu::with_items(h, &name, true, &[&Hazir::about(h, Some(&format!("{name} hakkında")), None)?, &Hazir::separator(h)?, &Hazir::services(h, Some("Servisler"))?, &Hazir::separator(h)?, &Hazir::hide(h, Some(&format!("{name} gizle")))?, &Hazir::hide_others(h, Some("Diğerlerini gizle"))?, &Hazir::show_all(h, Some("Tümünü göster"))?, &Hazir::separator(h)?, &it("quit", &format!("{name}’ten çık"), "Q")?])?;
    let file = Submenu::with_items(h, "Dosya", true, &[&it("open", "Aç…", "O")?, &it("save", "Kaydet", "S")?, &it("saveAs", "Farklı kaydet…", "Shift+S")?, &it("print", "Yazdır…", "P")?, &it("speak", "Sesli oku", "Shift+V")?, &it("reflow", "Düz metin görünümü", "4")?, &it("turnView", "Görünümü döndür", "Shift+R")?, &it("tools", "Araçlar…", "Shift+A")?, &it("properties", "Belge özellikleri…", "D")?, &it("preferences", "Tercihler…", "K")?, &it("close", "Belgeyi kapat", "W")?])?;
    // Geri al ve yinele tuşlarını sayfa karşılar: yazı alanındayken yazıyı, değilken belgeyi geri alır.
    let edit = Submenu::with_items(h, "Düzen", true, &[&it("undo", "Geri al", "")?, &it("redo", "Yinele", "")?, &Hazir::cut(h, Some("Kes"))?, &Hazir::copy(h, Some("Kopyala"))?, &Hazir::paste(h, Some("Yapıştır"))?, &Hazir::select_all(h, Some("Tümünü seç"))?, &it("marks", "Araç çubuğu", "E")?, &it("edit", "PDF Düzenle", "Shift+E")?, &it("find", "Bul…", "F")?])?;
    let view = Submenu::with_items(h, "Görünüm", true, &[&it("zoomIn", "Yakınlaştır", "Plus")?, &it("zoomOut", "Uzaklaştır", "-")?, &it("fit", "Genişliğe sığdır", "0")?, &it("actual", "Gerçek boyut", "1")?, &it("fitPage", "Sayfaya sığdır", "2")?, &it("read", "Okuma modu", "")?, &it("present", "Tam ekran", "L")?, &it("goPage", "Sayfaya git…", "Shift+N")?])?;
    h.set_menu(Menu::with_items(h, &[&app, &file, &edit, &view])?)?;
    h.on_menu_event(|h, e| { let w = h.state::<Arc<Pencerem>>(); if e.id() == "quit" { w.close() } else { w.send("command", &json!(e.id().as_ref())) } });
    Ok(())
}
fn version(app: &Path) -> Option<Option<String>> { app.exists().then(|| bundle_version(app)) }
/// Uygulama kurulum diskinden ya da İndirilenler'den açıldıysa Uygulamalar klasörüne taşımayı önerir.
pub fn offer_move(h: &AppHandle, veri: &Path) {
    let Some(me) = std::env::current_exe().ok().and_then(|p| p.ancestors().find(|a| a.extension().is_some_and(|e| e == "app")).map(Path::to_path_buf)) else { return };
    let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Applications");
    let all = PathBuf::from("/Applications");
    if me.starts_with(&all) || me.starts_with(&home) { return }
    let (memory, mine) = (veri.join("tasima.txt"), h.package_info().version.to_string());
    if std::fs::read_to_string(&memory).is_ok_and(|t| t == mine) { return }
    let name = me.file_name().unwrap().to_owned();
    // Yalnızca yeni kopya eskinin yerine geçer; kurulu sürüm aynı, daha yeni ya da bilinmiyorsa dokunulmaz.
    let there: Vec<_> = [&all, &home].iter().filter_map(|d| version(&d.join(&name))).collect();
    if !there.iter().all(|v| v.as_ref().is_some_and(|v| newer(&mine, v))) { return }
    let w = h.state::<Arc<Pencerem>>().inner().clone();
    let detail = if there.is_empty() { "Şu an başka bir klasörden çalışıyor. Taşırsan MED-PDF yeniden açılır." } else { "Uygulamalar klasöründe eski bir sürüm var. Taşırsan eskisi Çöp Sepeti’ne gider ve yerine bu sürüm gelir. MED-PDF yeniden açılır." };
    if w.ask(&Soru { kind: Tur::Soru, message: "MED-PDF Uygulamalar klasörüne taşınsın mı?".into(), detail: detail.into(), buttons: &["Taşı", "Şimdi değil"], default: 0, cancel: 1 }) != 0 { let _ = std::fs::write(memory, mine); return }
    let to = all.join(&name);
    let run = |c: &mut Command| c.output().is_ok_and(|o| o.status.success());
    let moved = || -> Result<(), &str> {
        if to.exists() {
            if run(Command::new("pgrep").arg("-f").arg(to.join("Contents/MacOS"))) { return Err("Uygulamalar klasöründeki MED-PDF açık. Onu kapatıp yeniden dene.") }
            let trash = PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".Trash").join(format!("{} {}.app", h.package_info().name, stamp()));
            std::fs::rename(&to, trash).map_err(|_| "Eski sürüm Çöp Sepeti’ne taşınamadı.")?;
        }
        // Kurulum diski salt okunurdur; paket imzasıyla birlikte kopyalanır.
        if !run(Command::new("ditto").arg(&me).arg(&to)) { return Err("Uygulamalar klasörüne yazılamadı.") }
        let _ = Command::new("xattr").args(["-dr", "com.apple.quarantine"]).arg(&to).output();
        Ok(())
    };
    match moved() {
        // Yeni kopya, bu uygulama kapandıktan sonra açılır.
        Ok(()) => if crate::APP.get().is_some_and(|a| a.close_all()) { let _ = Command::new("sh").args(["-c", "sleep 1; open -n \"$0\""]).arg(&to).spawn(); w.leave() },
        Err(e) => { w.ask(&Soru { kind: Tur::Uyari, message: "MED-PDF taşınamadı".into(), detail: format!("{e}\nMED-PDF’i Finder’da Uygulamalar klasörüne sürükleyerek de taşıyabilirsin."), buttons: &["Tamam"], default: 0, cancel: 0 }); }
    }
}
fn stamp() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()) }

pub fn web_pdf(h: &AppHandle, t: &Hedef, o: WebSecenek) -> Sonuc<Vec<u8>> {
    crate::web::pdf(h, t, o, |w, out, k| {
        let file = out.to_path_buf();
        w.with_webview(move |v| unsafe { save(&*v.inner().cast::<WKWebView>(), &*v.ns_window().cast::<NSWindow>(), &file, k) }).map_err(|_| "Sayfa PDF’e çevrilemedi.")?;
        // Yazma ayrı iş parçacığında sürer; dosya son satırına ulaşınca biter.
        let end = Instant::now() + Duration::from_secs(120);
        while Instant::now() < end {
            std::thread::sleep(Duration::from_millis(150));
            if std::fs::read(out).is_ok_and(|b| b[b.len().saturating_sub(1024)..].windows(5).any(|w| w == b"%%EOF")) { return Ok(()) }
        }
        Err("Sayfa PDF’e çevrilemedi.".into())
    })
}
pub fn loading(w: &tauri::WebviewWindow) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = w.with_webview(move |v| { let _ = tx.send(unsafe { (*v.inner().cast::<WKWebView>()).isLoading() }); });
    rx.recv_timeout(Duration::from_secs(5)).unwrap_or(true)
}
unsafe fn save(v: &WKWebView, win: &NSWindow, out: &Path, k: Kagit) {
    unsafe {
        let info = NSPrintInfo::init(NSPrintInfo::alloc());
        // Yön kâğıda uymazsa macOS eni ile boyunu değiştirir; kısa sayfada en, boydan uzundur.
        let (w, h) = if k.landscape { (k.h, k.w) } else { (k.w, k.h) };
        info.setOrientation(if w > h { NSPaperOrientation::Landscape } else { NSPaperOrientation::Portrait });
        info.setPaperSize(NSSize::new(w, h));
        for f in [NSPrintInfo::setTopMargin, NSPrintInfo::setBottomMargin, NSPrintInfo::setLeftMargin, NSPrintInfo::setRightMargin] { f(&info, 28.8) }
        info.setJobDisposition(NSPrintSaveJob);
        info.dictionary().setObject_forKey(&NSURL::fileURLWithPath(&NSString::from_str(&out.to_string_lossy())), objc2::runtime::ProtocolObject::from_ref(NSPrintJobSavingURL));
        v.configuration().preferences().setShouldPrintBackgrounds(k.background);
        let op = v.printOperationWithPrintInfo(&info);
        op.setShowsPrintPanel(false);
        op.setShowsProgressPanel(false);
        if let Some(view) = op.view() { view.setFrame(v.bounds()) }
        op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(win, None, None, std::ptr::null_mut());
    }
}
