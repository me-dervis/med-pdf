//! Linux'a özgü parça: gizli sayfayı WebKitGTK'nin yazdırma yoluyla PDF dosyasına yazar.
use cekirdek::belge::Belge;
use cekirdek::ileti::{Sonuc, hata};
use cekirdek::pencere::{Hedef, Soru, Tur, WebSecenek};
use gtk::gdk::prelude::GdkContextExt;
use gtk::gdk_pixbuf::{PixbufLoader, prelude::PixbufLoaderExt};
use gtk::prelude::{DialogExt, GtkWindowExt, MessageDialogExt, PrintOperationExt as _, WidgetExt, WidgetExtManual};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;
use tauri::{AppHandle, WebviewWindow};
use webkit2gtk::glib::translate::ToGlibPtr;
use webkit2gtk::{PrintOperation, PrintOperationExt, WebViewExt};

/// Açılamayan sayfada WebKit'in kendi hata sayfası yerine `false` gönderilir; parola sorulmaz, sunucunun kendi sayfası görünür.
pub fn watch(w: &WebviewWindow, tx: Sender<bool>) {
    let _ = w.with_webview(move |v| {
        let v = v.inner();
        v.connect_load_failed(move |_, _, _, _| { let _ = tx.send(false); true });
        v.connect_authenticate(|_, r| { unsafe { webkit2gtk::ffi::webkit_authentication_request_authenticate(r.to_glib_none().0, std::ptr::null_mut()) }; true });
    });
}
pub fn web_pdf(h: &AppHandle, t: &Hedef, o: WebSecenek) -> Sonuc<Vec<u8>> {
    crate::web::pdf(h, t, o, |w, out, k| {
        let uri = tauri::Url::from_file_path(out).map_err(|_| "Sayfa PDF’e çevrilemedi.")?.to_string();
        let (tx, rx) = channel();
        let bad = tx.clone();
        w.with_webview(move |v| {
            let v = v.inner();
            if let Some(s) = WebViewExt::settings(&v) { webkit2gtk::SettingsExt::set_print_backgrounds(&s, k.background) }
            let s = gtk::PrintSettings::new();
            s.set(gtk::PRINT_SETTINGS_OUTPUT_URI.as_str(), Some(&uri));
            s.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT.as_str(), Some("pdf"));
            s.set_printer("Print to File");
            let p = gtk::PageSetup::new();
            p.set_paper_size(&gtk::PaperSize::new_custom("medpdf", "MED-PDF", k.w, k.h, gtk::Unit::Points));
            p.set_orientation(if k.landscape { gtk::PageOrientation::Landscape } else { gtk::PageOrientation::Portrait });
            for f in [gtk::PageSetup::set_top_margin, gtk::PageSetup::set_bottom_margin, gtk::PageSetup::set_left_margin, gtk::PageSetup::set_right_margin] { f(&p, 28.8, gtk::Unit::Points) }
            let op = PrintOperation::new(&v);
            op.set_print_settings(&s);
            op.set_page_setup(&p);
            op.connect_finished(move |_| { let _ = tx.send(true); });
            op.connect_failed(move |_, _| { let _ = bad.send(false); });
            op.print();
        }).map_err(|_| "Sayfa PDF’e çevrilemedi.")?;
        if rx.recv_timeout(Duration::from_secs(120)) == Ok(true) { Ok(()) } else { hata("Sayfa PDF’e çevrilemedi.") }
    })
}

/// Yazım denetimi, tercih açıkken sayfanın istediği alanlarda çalışır; sözlükler sistemindir.
pub fn spelling(w: &WebviewWindow) {
    let _ = w.with_webview(|v| if let Some(c) = v.inner().context() { webkit2gtk::WebContextExt::set_spell_checking_languages(&c, &["tr_TR", "en_US"]); webkit2gtk::WebContextExt::set_spell_checking_enabled(&c, true) });
}
/// Enter `default` düğmesine basar; Esc ve pencereyi kapatmak vazgeçmektir.
pub fn ask(h: &AppHandle, w: Option<WebviewWindow>, q: &Soru) -> usize {
    let (tx, rx) = channel();
    let (warn, message, detail, default, cancel) = (q.kind == Tur::Uyari, q.message.clone(), q.detail.clone(), q.default as u16, q.cancel);
    let buttons: Vec<String> = q.buttons.iter().map(|s| s.to_string()).collect();
    let _ = h.run_on_main_thread(move || {
        let win = w.and_then(|w| w.gtk_window().ok());
        let d = gtk::MessageDialog::new(win.as_ref(), gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT, if warn { gtk::MessageType::Warning } else { gtk::MessageType::Question }, gtk::ButtonsType::None, &message);
        d.set_secondary_text(Some(&detail));
        for (i, b) in buttons.iter().enumerate() { d.add_button(b, gtk::ResponseType::Other(i as u16)); }
        d.set_default_response(gtk::ResponseType::Other(default));
        d.connect_response(move |d, r| { let _ = tx.send(match r { gtk::ResponseType::Other(i) => i as usize, _ => cancel }); unsafe { d.destroy() } });
        d.show_all();
        d.present();
    });
    rx.recv().unwrap_or(q.cancel)
}
/// Dosyayı dosya yöneticisinde seçili gösterir; yönetici bunu bilmiyorsa klasörü açar.
pub fn show_in_folder(p: &Path) {
    let shown = tauri::Url::from_file_path(p).is_ok_and(|u| std::process::Command::new("dbus-send").args(["--session", "--print-reply", "--reply-timeout=3000", "--dest=org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems"]).arg(format!("array:string:{}", u.as_str().replace(',', "%2C"))).arg("string:").output().is_ok_and(|o| o.status.success()));
    if !shown && let Some(d) = p.parent() { let _ = open::that_detached(d); }
}
/// Belgeyi sistemin yazdırma penceresinde açar; her sayfanın yönü kendine göredir, kâğıttan büyük sayfa sığdırılır. `file`: pencere açmadan bu dosyaya yazdırır (deneme).
pub fn print(h: &AppHandle, w: Option<WebviewWindow>, d: &Arc<Belge>, file: Option<PathBuf>) -> Sonuc<()> {
    let (tx, rx) = channel();
    let d = d.clone();
    let _ = h.run_on_main_thread(move || {
        let (pages, bad) = (Arc::new(d.pages()), std::rc::Rc::new(std::cell::Cell::new(false)));
        let op = gtk::PrintOperation::new();
        op.set_n_pages(pages.len() as i32);
        op.set_job_name(&d.name());
        op.set_use_full_page(true);
        op.set_unit(gtk::Unit::Points);
        let (sizes, exact) = (pages.clone(), file.is_some());
        op.connect_request_page_setup(move |_, _, i, s| if let Some(p) = sizes.get(i as usize) {
            if exact { s.set_paper_size(&gtk::PaperSize::new_custom("medpdf", "MED-PDF", p.width, p.height, gtk::Unit::Points)) } else { s.set_orientation(if p.width > p.height { gtk::PageOrientation::Landscape } else { gtk::PageOrientation::Portrait }) }
        });
        let failed = bad.clone();
        op.connect_draw_page(move |op, c, i| {
            let draw = || -> Option<()> {
                let p = pages.get(i as usize)?;
                let l = PixbufLoader::with_type("jpeg").ok()?;
                let ok = l.write(&cekirdek::yazdir::page_jpeg(&d, i as usize, cekirdek::yazdir::dpi_for(p.width, p.height)).ok()?).is_ok();
                l.close().ok()?;
                let b = l.pixbuf().filter(|_| ok)?;
                let k = f64::min(1.0, f64::min(c.width() / p.width, c.height() / p.height));
                let cr = c.cairo_context()?;
                cr.translate((c.width() - p.width * k) / 2.0, (c.height() - p.height * k) / 2.0);
                cr.scale(p.width * k / b.width() as f64, p.height * k / b.height() as f64);
                cr.set_source_pixbuf(&b, 0.0, 0.0);
                cr.paint().ok()
            };
            if draw().is_none() { failed.set(true); op.cancel() }
        });
        let win = w.and_then(|w| w.gtk_window().ok());
        let how = match &file { Some(f) => { op.set_export_filename(f); gtk::PrintOperationAction::Export } None => gtk::PrintOperationAction::PrintDialog };
        let r = op.run(how, win.as_ref());
        let _ = tx.send(if bad.get() { Some("Bazı sayfalar yazdırmaya hazırlanamadı; boş sayfa çıkmasın diye yazdırma durduruldu.") } else if r.is_err() { Some("Yazdırılamadı. Yazıcı bağlantısını kontrol et.") } else { None });
    });
    match rx.recv().unwrap_or(None) { Some(m) => hata(m), None => Ok(()) }
}
