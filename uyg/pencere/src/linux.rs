//! Linux'a özgü parça: gizli sayfayı WebKitGTK'nin yazdırma yoluyla PDF dosyasına yazar.
use cekirdek::ileti::{Sonuc, hata};
use cekirdek::pencere::{Hedef, WebSecenek};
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
