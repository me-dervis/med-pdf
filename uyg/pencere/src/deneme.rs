//! Otomatik testlerin tutamağı (yalnızca `sinama` özelliğiyle derlenir): sorular ekrana gelmez, yanıtları test süreci verir.
use crate::app;
use crate::pencere::Pencerem;
use cekirdek::belge::Belge;
use cekirdek::ileti::{Deger, Sonuc, hata};
#[cfg(windows)]
use cekirdek::yazdir;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// Test sürecine sorar: tek satır JSON gider, tek satır JSON gelir.
pub fn ask<T: serde::de::DeserializeOwned>(kind: &str, v: Value) -> Option<T> {
    let port: u16 = std::env::var("MEDPDF_TEST_SORU").ok()?.parse().ok()?;
    let mut s = TcpStream::connect(("127.0.0.1", port)).expect("test sorusu");
    writeln!(s, "{}", json!({ "kind": kind, "args": v })).ok()?;
    let mut l = String::new();
    BufReader::new(s).read_line(&mut l).ok()?;
    serde_json::from_str(&l).ok()
}
pub fn own(p: &Pencerem, channel: &str, a: &Deger) -> Sonuc<Deger> {
    let a_ = app();
    let doc = |i: usize| -> Sonuc<Arc<Belge>> { let l = a_.acik.lock().unwrap(); match a.v[i].as_str() { Some(id) => l.iter().find(|d| d.id == id).cloned(), None => l.last().cloned() }.ok_or_else(|| "belge yok".into()) };
    let w = p.win().ok_or("pencere yok")?;
    Ok(match channel {
        "deneme:docs" => a_.acik.lock().unwrap().iter().map(|d| json!({ "id": d.id, "pid": d.motor.pid() })).collect::<Value>().into(),
        "deneme:engine" => doc(0)?.motor.ask(a.at(1).str(), a.at(2))?,
        "deneme:edit" => doc(0)?.edit(a.at(1), false)?.into(),
        "deneme:kill" => { doc(0)?.motor.kill(); Deger::default() }
        "deneme:stop" => { doc(0)?.motor.close(); Deger::default() }
        #[cfg(windows)]
        "deneme:preparePrint" => { p.prepare(&doc(0)?)?; Deger::default() }
        "deneme:back" => if p.light.load(std::sync::atomic::Ordering::SeqCst) { "#ffffff" } else { "#25292a" }.into(),
        #[cfg(target_os = "macos")]
        "deneme:print" => { crate::mac::print(&p.h, Some(w), &doc(0)?, Some(PathBuf::from(a.at(1).str())))?; true.into() }
        #[cfg(target_os = "macos")]
        "deneme:bitir" => { crate::mac::terminate(&p.h); Deger::default() }
        #[cfg(target_os = "macos")]
        "deneme:tuslar" => { let l: Vec<String> = a.v[0].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect(); serde_json::json!(crate::mac::keys(&p.h, l, a.v[1].as_u64().unwrap_or(0) as usize)).into() }
        #[cfg(target_os = "linux")]
        "deneme:print" => { crate::linux::print(&p.h, Some(w), &doc(0)?, Some(PathBuf::from(a.at(1).str())))?; true.into() }
        #[cfg(windows)]
        "deneme:print" => yazdir::with_preview(&a_.ort, &*doc(0)?, Some(&PathBuf::from(a.at(1).str())))?.into(),
        "deneme:send" => { cekirdek::pencere::Pencere::send(p, a.at(0).str(), &a.v[1]); Deger::default() }
        "deneme:size" => { let _ = w.set_size(tauri::LogicalSize::new(a.v[0].as_f64().unwrap_or(1280.0), a.v[1].as_f64().unwrap_or(860.0))); Deger::default() }
        "deneme:close" => { let _ = w.close(); Deger::default() }
        // Uygulamanın kendi web görünümünde çalıştırır: WKWebView ve WebKitGTK'ya test aracı bağlanamaz.
        "deneme:calistir" => {
            let (tx, rx) = std::sync::mpsc::channel();
            *YANIT.lock().unwrap() = Some(tx);
            let _ = w.eval(format!("(async()=>{{let r;try{{r={{value:await({})}}}}catch(e){{r={{error:String(e)}}}}await window.__medpdfCagir('deneme:yanit',JSON.stringify(r))}})()", a.at(0).str()));
            rx.recv_timeout(Duration::from_secs(30)).map_err(|_| "Pencere yanıt vermedi.")?.into()
        }
        "deneme:yanit" => { if let Some(tx) = YANIT.lock().unwrap().take() { let _ = tx.send(a.at(0).str().to_string()); } Deger::default() }
        "deneme:web" => cekirdek::pencere::Pencere::web_pdf(p, &cekirdek::pencere::Hedef::Dosya(a.at(0).str().into()), cekirdek::pencere::WebSecenek { landscape: false, background: true, whole: false })?.into(),
        _ => return hata("bilinmeyen deneme isteği")
    })
}

static YANIT: Mutex<Option<std::sync::mpsc::Sender<String>>> = Mutex::new(None);

/// Test köprüsü: arayüz bir test tarayıcısında, uygulamanın geri kalanı kendi sürecinde çalışır (Mac ve Linux'ta pencerenin içine test aracı girmez).
struct Kopru { h: tauri::AppHandle, betik: String, dinleyen: Mutex<Vec<TcpStream>>, bekleyen: Mutex<Vec<String>> }
static KOPRU: OnceLock<Kopru> = OnceLock::new();
/// Arayüz test tarayıcısında mı? O zaman kendi penceremiz boş kalır.
pub fn outside() -> bool { std::env::var_os("MEDPDF_TEST_YUZ").is_some() }
/// Olay test tarayıcısına gittiyse `true`.
pub fn send(channel: &str, v: &Value) -> bool {
    if !outside() { return false }
    let Some(k) = KOPRU.get() else { return false };
    let line = format!("data: {}\n\n", json!([channel, v]));
    let mut l = k.dinleyen.lock().unwrap();
    l.retain_mut(|s| s.write_all(line.as_bytes()).is_ok());
    if l.is_empty() { k.bekleyen.lock().unwrap().push(line) }
    true
}
pub fn listen(h: &tauri::AppHandle, betik: String) {
    let Some(file) = std::env::var_os("MEDPDF_TEST_KOPRU") else { return };
    let port: u16 = std::env::var("MEDPDF_TEST_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(0);
    let l = TcpListener::bind(("127.0.0.1", port)).expect("test köprüsü");
    let _ = KOPRU.set(Kopru { h: h.clone(), betik, dinleyen: Mutex::default(), bekleyen: Mutex::default() });
    std::fs::write(file, l.local_addr().unwrap().port().to_string()).expect("test köprüsü");
    std::thread::spawn(move || for s in l.incoming().flatten() { std::thread::spawn(move || { let _ = serve(s); }); });
}
fn serve(mut s: TcpStream) -> std::io::Result<()> {
    let k = KOPRU.get().unwrap();
    let mut r = BufReader::new(s.try_clone()?);
    loop {
        let (mut first, mut len, mut channel) = (String::new(), 0, String::new());
        if r.read_line(&mut first)? == 0 { return Ok(()) }
        loop {
            let mut l = String::new();
            r.read_line(&mut l)?;
            let Some((n, v)) = l.trim_end().split_once(':') else { break };
            match n.to_ascii_lowercase().as_str() { "content-length" => len = v.trim().parse().unwrap_or(0), "kanal" => channel = v.trim().into(), _ => {} }
        }
        let mut body = vec![0; len];
        r.read_exact(&mut body)?;
        let path = first.split(' ').nth(1).unwrap_or("/").split('?').next().unwrap_or("/").to_string();
        let mut answer = |code: u16, kind: &str, b: &[u8]| -> std::io::Result<()> { s.write_all(format!("HTTP/1.1 {code} x\r\ncontent-type: {kind}\r\ncontent-length: {}\r\ncache-control: no-store\r\n\r\n", b.len()).as_bytes())?; s.write_all(b) };
        match path.as_str() {
            "/cagir" => { let (tx, rx) = std::sync::mpsc::channel(); crate::run(&k.h, channel, &body, move |b| { let _ = tx.send(b); }); answer(200, "application/octet-stream", &rx.recv().unwrap_or_default())? }
            "/betik" => answer(200, "text/javascript; charset=utf-8", k.betik.as_bytes())?,
            "/olay" => {
                s.write_all(b"HTTP/1.1 200 x\r\ncontent-type: text/event-stream\r\ncache-control: no-store\r\n\r\n")?;
                let mut l = k.dinleyen.lock().unwrap();
                for x in k.bekleyen.lock().unwrap().drain(..) { s.write_all(x.as_bytes())? }
                l.push(s);
                return Ok(())
            }
            p => match k.h.asset_resolver().get(p.into()) { Some(a) => answer(200, &a.mime_type, &a.bytes)?, None => answer(404, "text/plain", b"yok")? }
        }
    }
}
