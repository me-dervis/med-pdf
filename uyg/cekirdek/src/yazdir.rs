//! Yazdırma. Windows'ta sistemin yazdırma penceresini önizlemeyle açan yardımcı (native/yazdir.cs) kullanılır.
use crate::belge::Belge;
use crate::dizi;
use crate::ileti::{Sonuc, hata};
use crate::surec::{Ortam, command};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;

/// Sayfayı motor sürecinde çizer, JPEG verir.
pub fn page_jpeg(d: &Belge, page: usize, dpi: f64) -> Sonuc<Vec<u8>> {
    let b = d.motor.ask("render", dizi![page, dpi / 72.0, true])?;
    let (w, h) = (b.get("width").to::<u32>()?, b.get("height").to::<u32>()?);
    let rgb: Vec<u8> = b.get("data").bytes()?.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
    let mut out = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92).encode(&rgb, w, h, image::ExtendedColorType::Rgb8).map_err(|_| "Sayfa yazdırmaya hazırlanamadı.")?;
    Ok(out)
}
/// Pencere hiç açılamadıysa `false` döner. `file`: pencere açmadan bu dosyaya yazdırır (deneme).
pub fn with_preview(o: &Ortam, d: &Belge, file: Option<&Path>) -> Sonuc<bool> {
    let helper = o.kaynak.join("medpdf-yazdir.exe");
    if !cfg!(windows) || !helper.exists() { return Ok(false) }
    let mut c = command(helper);
    if let Some(f) = file { c.arg("--dosya").arg(f); }
    let Ok(mut p) = c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else { return Ok(false) };
    let (mut to, from) = (p.stdin.take().unwrap(), BufReader::new(p.stdout.take().unwrap()));
    // Yazdırma penceresi açıkken belge değişmesin; yardımcı çökse bile aşağıda açılır.
    let handle = if file.is_some() { 0 } else { o.pencere.enable(false); o.pencere.handle() };
    let pages = d.pages();
    let _ = write!(to, "{handle} {}\n{}\n{}", pages.len(), d.name().replace(['\r', '\n'], " "), pages.iter().map(|s| format!("{} {}\n", s.width, s.height)).collect::<String>()).and_then(|_| to.flush());
    let (mut opened, mut result) = (file.is_some(), String::new());
    for l in from.lines() {
        let Ok(l) = l else { break };
        let l = l.trim();
        let ask: Option<(usize, f64)> = l.strip_prefix("SAYFA ").and_then(|r| r.split_once(' ')).and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?)));
        match ask {
            Some((n, dpi)) => { let j = page_jpeg(d, n, dpi).unwrap_or_default(); let _ = to.write_all(&(j.len() as i32).to_le_bytes()).and_then(|_| to.write_all(&j)).and_then(|_| to.flush()); }
            None if l == "PENCERE" => opened = true,
            None => result = l.into()
        }
    }
    drop(to);
    let _ = p.wait();
    if file.is_none() { o.pencere.enable(true) }
    if result == "TAMAM" || result == "IPTAL" { return Ok(true) }
    eprintln!("Yazdırma yardımcısı: {}", if result.is_empty() { "yanıt vermeden kapandı" } else { &result });
    if opened { hata("Yazdırılamadı. Yazıcı bağlantısını kontrol et.") } else { Ok(false) }
}
