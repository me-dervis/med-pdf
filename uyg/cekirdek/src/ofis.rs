//! Kurulu Microsoft Office ya da LibreOffice ile belgeyi PDF'e çevirir, Outlook'ta taslak açar, tarayıcıdan sayfa alır. Dosyadaki makrolar çalıştırılmaz.
use crate::araclar::belge_disi::decode_text;
use crate::dosya::{base, ext, is_foreign, stem, uuid};
use crate::ileti::{Bayt, Sonuc, hata};
use crate::pencere::{Soru, Tur};
use crate::surec::{Ortam, command};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::{Duration, Instant};

fn kind_of(e: &str) -> Option<&'static str> {
    Some(match e { "docx" | "doc" | "rtf" | "odt" => "Word", "xlsx" | "xls" | "csv" | "ods" => "Excel", "pptx" | "ppt" | "odp" => "PowerPoint", _ => return None })
}
/// Programı süresi içinde çalıştırır; süre dolarsa kapatır. Çıktısını verir.
fn run(c: &mut Command, limit: Duration) -> Result<String, String> {
    use std::io::Read;
    let mut p = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let read = |r: Option<Box<dyn Read + Send>>| std::thread::spawn(move || { let mut b = vec![]; if let Some(mut r) = r { let _ = r.read_to_end(&mut b); } String::from_utf8_lossy(&b).into_owned() });
    let out = read(p.stdout.take().map(|s| Box::new(s) as _));
    let err = read(p.stderr.take().map(|s| Box::new(s) as _));
    let end = Instant::now() + limit;
    let ok = loop {
        match p.try_wait() { Ok(Some(s)) => break s.success(), Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(40)), _ => { let _ = p.kill(); let _ = p.wait(); return Err("süre doldu".into()) } }
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if ok { Ok(out) } else { Err(err) }
}
/// Betik metni sabittir; dosya adları ortam değişkeniyle geçer, komutun parçası olamaz.
fn powershell(script: &str, env: &[(&str, &str)], limit: u64) -> Result<String, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let all = format!("$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8\n{script}");
    let b: Vec<u8> = all.encode_utf16().flat_map(u16::to_le_bytes).collect();
    run(command("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", &STANDARD.encode(b)]).envs(env.iter().copied()), Duration::from_secs(limit))
}
// 3: makrolar kapalı. Parola sorusu pencerede kalmasın diye boşa bir parola verilir; korumalı dosya hata döner.
// Kullanıcı bu sırada kendi dosyasını aynı pencerede açtıysa program kapatılmaz, görünür yapılır. Yeni sürecin numarası, takılırsa kapatılabilsin diye yazılır.
const WORD: &str = "$o=@(Get-Process WINWORD -EA 0|%{$_.Id});$a=New-Object -ComObject Word.Application;try{$a.Visible=$false;$a.DisplayAlerts=0;$a.AutomationSecurity=3
Get-Process WINWORD -EA 0|?{$o -notcontains $_.Id}|%{$_.Id}|Set-Content $env:M_PID
$d=$a.Documents.Open($env:M_IN,$false,$true,$false,'-');$d.ExportAsFixedFormat($env:M_OUT,17)}finally{if($d){$d.Close([ref]0)};if($a.Documents.Count -eq 0){$a.Quit([ref]0)}else{$a.Visible=$true}}";
const EXCEL: &str = "$o=@(Get-Process EXCEL -EA 0|%{$_.Id});$a=New-Object -ComObject Excel.Application;try{$a.Visible=$false;$a.DisplayAlerts=$false;$a.AutomationSecurity=3;$a.AskToUpdateLinks=$false
Get-Process EXCEL -EA 0|?{$o -notcontains $_.Id}|%{$_.Id}|Set-Content $env:M_PID
$b=$a.Workbooks.Open($env:M_IN,0,$true,5,'-');$b.ExportAsFixedFormat(0,$env:M_OUT)}finally{if($b){$b.Close($false)};if($a.Workbooks.Count -eq 0){$a.Quit()}else{$a.Visible=$true;$a.DisplayAlerts=$true}}";
/// Süresi dolan çevirinin gizli Office süreci; penceresi görünüyorsa kullanıcınındır, dokunulmaz.
const CLOSE: &str = "$l=@(Get-Content $env:M_PID);if($l.Count -eq 1){Get-Process -Id $l[0]|?{'WINWORD','EXCEL' -contains $_.ProcessName -and $_.MainWindowHandle -eq 0}|Stop-Process -Force}";
// PowerPoint tek süreçtir; kullanıcının açık sunusu varsa kapatılmaz.
const POWERPOINT: &str = "$a=New-Object -ComObject PowerPoint.Application;try{$a.AutomationSecurity=3
$p=$a.Presentations.Open($env:M_IN,-1,0,0);$p.SaveAs($env:M_OUT,32);$p.Close()}finally{if($a.Presentations.Count -eq 0){$a.Quit()}}";

fn libre_office() -> Option<PathBuf> {
    std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("LibreOffice/program/soffice.exe")).into_iter()
        .chain(["/Applications/LibreOffice.app/Contents/MacOS/soffice", "/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice"].map(PathBuf::from)).find(|p| p.exists())
}
/// CSV satırları. Tırnak kapanmadan dosya biterse `None`.
fn rows(t: &str, sep: char, quotes: bool) -> Option<Vec<Vec<String>>> {
    let (mut all, mut row, mut cell, mut open) = (vec![], vec![], String::new(), false);
    let mut it = t.chars().peekable();
    let mut start = true;
    while let Some(c) = it.next() {
        if open { if c != '"' { cell.push(c) } else if it.next_if_eq(&'"').is_some() { cell.push('"') } else { open = false } continue }
        if quotes && start && c == '"' { (open, start) = (true, false); continue }
        start = c == sep || c == '\n' || c == '\r';
        if c == sep { row.push(std::mem::take(&mut cell)) }
        else if start { if c == '\r' { it.next_if_eq(&'\n'); } row.push(std::mem::take(&mut cell)); all.push(std::mem::take(&mut row)) }
        else { cell.push(c) }
    }
    if !cell.is_empty() || !row.is_empty() { row.push(cell); all.push(row) }
    (!open).then_some(all)
}
/// Ayraç, en çok satırı aynı sayıda sütuna bölendir; ilk satırdaki `sep=;` bildirimi önce gelir.
fn table(t: &str) -> Vec<Vec<String>> {
    let read = |t: &str, d: char| rows(t, d, true).or_else(|| rows(t, d, false)).unwrap_or_default();
    let (first, rest) = t.split_once('\n').unwrap_or((t, ""));
    if let Some(d) = first.trim_end().strip_prefix("sep=").and_then(|d| d.chars().next()) { return read(rest, d) }
    let head: String = t.split_inclusive('\n').take(200).collect();
    let score = |d: char| {
        let mut n = std::collections::HashMap::new();
        for r in read(&head, d).iter().filter(|r| r.len() > 1) { *n.entry(r.len()).or_insert(0) += 1 }
        n.into_values().max().unwrap_or(0)
    };
    let mut best = (';', 0);
    for d in [';', '\t', '|', ','] { let s = score(d); if s > best.1 { best = (d, s) } }
    read(t, best.0)
}
/// CSV'yi, her hücresi yazı olan bir Excel tablosuna (XML) çevirir: Türkçe harfler, uzun sayılar ve baştaki sıfırlar dosyadaki gibi kalır.
fn csv_sheet(t: &str) -> Option<String> {
    let l = table(t);
    if l.iter().flatten().all(|c| c.trim().is_empty()) { return None }
    let (mut wide, mut body) = (vec![], String::new());
    let number = regex::Regex::new(r"^\s*[-+]?\d[\d.,]*\s*%?\s*$").unwrap();
    for r in &l {
        body += "<Row>";
        for (i, c) in r.iter().enumerate() {
            if wide.len() <= i { wide.push(4) }
            wide[i] = c.lines().map(|s| s.chars().count()).max().unwrap_or(0).clamp(wide[i], 50);
            body += if number.is_match(c) { r#"<Cell ss:StyleID="s"><Data ss:Type="String">"# } else { r#"<Cell ss:StyleID="y"><Data ss:Type="String">"# };
            for k in c.chars() { match k { '&' => body += "&amp;", '<' => body += "&lt;", '>' => body += "&gt;", '\n' => body += "&#10;", '\t' => body.push(k), '\0'..='\x1f' | '\u{fffe}' | '\u{ffff}' => {}, _ => body.push(k) } }
            body += "</Data></Cell>";
        }
        body += "</Row>";
    }
    let columns: String = wide.iter().map(|w| format!(r#"<Column ss:AutoFitWidth="0" ss:Width="{}"/>"#, w * 6 + 8)).collect();
    let style = |id, side| format!(r#"<Style ss:ID="{id}"><Alignment ss:Horizontal="{side}" ss:Vertical="Top" ss:WrapText="1"/><NumberFormat ss:Format="@"/></Style>"#);
    Some(format!(r#"<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles>{}{}</Styles><Worksheet ss:Name="Sayfa1"><Table>{columns}{body}</Table></Worksheet></Workbook>"#, style("y", "Left"), style("s", "Right")))
}
pub fn office_to_pdf(o: &Ortam, p: &Path) -> Sonuc<Vec<u8>> {
    let Some(kind) = kind_of(&ext(&base(p))) else { return hata("Bu dosya türü çevrilemiyor.") };
    // Office burada Korumalı Görünüm olmadan açar; kullanıcı bunu bir kez bilerek kabul eder.
    static ASKED: AtomicBool = AtomicBool::new(false);
    if ext(&base(p)) != "csv" && is_foreign(p) && !ASKED.load(Relaxed) {
        let q = Soru { kind: Tur::Soru, message: "Bu dosya internetten ya da e-postadan gelmiş. Çevrilsin mi?".into(), detail: format!("“{}” Office’te Korumalı Görünüm olmadan açılacak. Makrolar çalıştırılmaz. Gönderene güveniyorsan devam et; MED-PDF kapanana dek bir daha sorulmaz.", base(p)), buttons: &["Çevir", "Vazgeç"], default: 1, cancel: 1 };
        if o.pencere.ask(&q) != 0 { return hata("Dosya çevrilmedi.") }
        ASKED.store(true, Relaxed);
    }
    let dir = o.gecici.join(format!("medpdf-ofis-{}", uuid()));
    std::fs::create_dir_all(&dir)?;
    let r = if ext(&base(p)) != "csv" { convert(kind, p, &dir) } else {
        let sheet = dir.join("tablo.xml");
        std::fs::read(p).map_err(Into::into).and_then(|b| csv_sheet(&decode_text(&b)).ok_or_else(|| "Bu CSV dosyası boş.".into())).and_then(|s| Ok(std::fs::write(&sheet, s)?)).and_then(|_| convert(kind, &sheet, &dir))
    };
    for _ in 0..5 { if std::fs::remove_dir_all(&dir).is_ok() { break } std::thread::sleep(Duration::from_millis(200)) }
    r
}
fn convert(kind: &str, p: &Path, dir: &Path) -> Sonuc<Vec<u8>> {
    let (out, pid) = (dir.join("cikti.pdf"), dir.join("surec.txt"));
    let mut failure = "Bu dosyayı çevirmek için bilgisayarda Microsoft Office ya da LibreOffice kurulu olmalı.";
    if cfg!(windows) && powershell(&format!("if([type]::GetTypeFromProgID('{kind}.Application')){{'1'}}"), &[], 180).is_ok_and(|s| s.trim() == "1") {
        match powershell(match kind { "Word" => WORD, "Excel" => EXCEL, _ => POWERPOINT }, &[("M_IN", &p.to_string_lossy()), ("M_OUT", &out.to_string_lossy()), ("M_PID", &pid.to_string_lossy())], 180) {
            Ok(_) => if let Ok(b) = std::fs::read(&out) { return Ok(b) },
            Err(e) => { eprintln!("Office çevirisi: {e}"); if pid.exists() { let _ = powershell(CLOSE, &[("M_PID", &pid.to_string_lossy())], 30); } }
        }
        failure = "Office bu dosyayı çeviremedi. Dosya parolalı, bozuk ya da başka bir programda açık olabilir.";
    }
    let Some(lo) = libre_office() else { return hata(failure) };
    let profile = url::Url::from_directory_path(dir.join("profil")).map(String::from).unwrap_or_default();
    run(command(lo).arg(format!("-env:UserInstallation={profile}")).args(["--headless", "--convert-to", "pdf", "--outdir"]).arg(dir).arg(p), Duration::from_secs(180)).map_err(|_| "LibreOffice bu dosyayı çeviremedi.")?;
    std::fs::read(dir.join(format!("{}.pdf", stem(&base(p))))).map_err(|_| "LibreOffice bu dosyayı çeviremedi.".into())
}
/// Taslağı ekranda açar; göndermek kullanıcıya kalır. Outlook yoksa `false` döner.
pub fn outlook_draft(file: &Path, subject: &str) -> bool {
    cfg!(windows) && powershell("if([type]::GetTypeFromProgID('Outlook.Application')){$a=New-Object -ComObject Outlook.Application;$m=$a.CreateItem(0);$m.Subject=$env:M_KONU;[void]$m.Attachments.Add($env:M_IN);$m.Display($false);'1'}", &[("M_IN", &file.to_string_lossy()), ("M_KONU", subject)], 60).is_ok_and(|s| s.trim() == "1")
}
/// Windows'un tarayıcı arayüzünden (WIA) sayfa alır. Tarayıcı yoksa `None`, kullanıcı vazgeçerse boş bayt döner.
pub fn scan_page(o: &Ortam) -> Sonuc<Option<Bayt>> {
    if !cfg!(windows) { return hata("Tarayıcıdan alma şimdilik yalnızca Windows’ta var. Tarayıcının kendi uygulamasıyla resim kaydedip “Resimlerden PDF” aracını kullan.") }
    let file = o.gecici.join(format!("medpdf-tarama-{}.jpg", uuid()));
    let r = powershell("$m=New-Object -ComObject WIA.DeviceManager;$n=0;foreach($d in $m.DeviceInfos){if($d.Type -eq 1){$n++}}
if($n -eq 0){'yok'}else{$c=New-Object -ComObject WIA.CommonDialog;$i=$c.ShowAcquireImage(1,0,131072,'{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}',$false,$true,$false)
if($i -eq $null){'vazgec'}else{$i.SaveFile($env:M_OUT);'tamam'}}", &[("M_OUT", &file.to_string_lossy())], 600);
    let b = std::fs::read(&file);
    let _ = std::fs::remove_file(&file);
    match r.as_deref().map(str::trim) {
        Ok("yok") => Ok(None), Ok("tamam") => Ok(Some(Arc::new(b?))), Ok(_) => Ok(Some(Arc::default())),
        Err(e) => { eprintln!("Tarama: {e}"); hata("Tarayıcı yanıt vermedi. Açık ve bağlı olduğunu denetle.") }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn csv_columns_are_found_and_cells_stay_as_written() {
        for d in [";", ",", "\t", "|"] {
            let t = ["Ad", "Kod", "Not"].join(d) + "\r\n" + &["Çığ", "00123", "\"a\"\"b\r\nc\""].join(d) + "\r\n";
            assert_eq!(table(&t), [["Ad", "Kod", "Not"], ["Çığ", "00123", "a\"b\r\nc"]], "{d:?}");
        }
        assert_eq!(table("Tutar;Oran\n1,5;2,5\n3,5;4,5"), [["Tutar", "Oran"], ["1,5", "2,5"], ["3,5", "4,5"]]);
        assert_eq!(table("1,5;2,5\n3,5;4,5").len(), 2);
        assert_eq!(table("1,5;2,5\n3,5;4,5")[0], ["1,5", "2,5"]);
        assert_eq!(table("sep=|\r\na;b|c"), [["a;b", "c"]]);
        // Kapanmayan tırnak dosyanın kalanını yutmaz.
        assert_eq!(table("a;\"b\nc;d"), [["a", "\"b"], ["c", "d"]]);
        let x = csv_sheet(&decode_text(&encoding_rs::WINDOWS_1254.encode("Şehir;No\nIğdır <&>;12345678901234567890").0)).unwrap();
        assert!(x.contains(">Şehir<") && x.contains(">Iğdır &lt;&amp;&gt;<") && x.contains(r#"<Cell ss:StyleID="s"><Data ss:Type="String">12345678901234567890<"#));
        assert!(csv_sheet("\n;;\n").is_none());
    }
}
