//! Dosya yazma ve dışarıdan gelen adların temizlenmesi.
use crate::ileti::Sonuc;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub fn random(n: usize) -> Vec<u8> { let mut b = vec![0; n]; getrandom::fill(&mut b).expect("rastgele sayı"); b }
pub fn uuid() -> String {
    let mut b = random(16);
    b[6] = b[6] & 15 | 64;
    b[8] = b[8] & 63 | 128;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}
/// Önce aynı klasöre yazar, diske işletir, sonra yerine koyar. Yarıda kesilirse eski dosya olduğu gibi kalır.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Sonuc<()> {
    let tmp = path.with_file_name(format!(".{}.{}.tmp", path.file_name().unwrap_or_default().to_string_lossy(), &uuid()[..8]));
    let go = || -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        #[cfg(unix)]
        if let Ok(m) = fs::metadata(path) { f.set_permissions(m.permissions())? }
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        // Windows'ta virüs tarayıcı ya da eşitleme programı hedefi bir anlığına açık tutabilir; 2 saniye kadar yeniden denenir.
        let mut left = 20;
        while let Err(e) = fs::rename(&tmp, path) {
            let busy = e.kind() == std::io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(32 | 33) if cfg!(windows));
            if left == 0 || !busy { return Err(e) }
            left -= 1;
            std::thread::sleep(Duration::from_millis(100));
        }
        Ok(())
    };
    go().map_err(|e| { let _ = fs::remove_file(&tmp); e.into() })
}
/// Addaki uzantı, noktasız ve küçük harf.
pub fn ext(name: &str) -> String { Path::new(name).extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase() }
pub fn base(p: &Path) -> String { p.file_name().unwrap_or_default().to_string_lossy().into_owned() }
/// Uzantısı atılmış ad.
pub fn stem(name: &str) -> &str { match name.rfind('.') { Some(i) if i > 0 && i + 1 < name.len() => &name[..i], _ => name } }

/// Eklerin adı belgeyi hazırlayandan gelir: klasör yolu, denetim ve yön değiştirme karakterleri temizlenir.
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['\\', '/']).next().unwrap_or("");
    let whole: String = last.chars().map(|c| if matches!(c, '\0'..='\x1f' | '\x7f' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { c }).collect();
    let whole = whole.trim_start_matches('.').trim_end_matches(['.', ' ']);
    // Uzun ad sondan kısaltılır; uzantı korunur.
    let ext = whole.rfind('.').map(|i| &whole[i..]).filter(|e| (2..=11).contains(&e.chars().count()) && !e.contains(' ')).unwrap_or("");
    let clean = if whole.chars().count() > 150 { format!("{}{ext}", whole.chars().take(150 - ext.chars().count()).collect::<String>().trim_end()) } else { whole.to_string() };
    if clean.is_empty() { return "ek".into() }
    let head = clean.split('.').next().unwrap().to_ascii_lowercase();
    let port = head.len() == 4 && (head.starts_with("com") || head.starts_with("lpt")) && head.ends_with(|c: char| c.is_ascii_digit());
    if port || ["con", "prn", "aux", "nul"].contains(&&head[..]) { format!("_{clean}") } else { clean }
}
/// Dosyaya "internetten geldi" işareti koyar; Office onu Korumalı Görünüm'de açar. İşaret tutmayan disklerde (FAT) sessizce geçilir.
pub fn mark_foreign(p: &Path) { if cfg!(windows) { let mut s = p.as_os_str().to_owned(); s.push(":Zone.Identifier"); let _ = fs::write(s, "[ZoneTransfer]\r\nZoneId=3\r\n"); } }
/// İnternetten ya da e-postadan geldiği işaretlenmiş mi?
pub fn is_foreign(p: &Path) -> bool {
    let mut s = p.as_os_str().to_owned();
    s.push(":Zone.Identifier");
    cfg!(windows) && fs::read(s).is_ok_and(|b| String::from_utf8_lossy(&b).lines().any(|l| l.trim().strip_prefix("ZoneId=").and_then(|n| n.trim().parse::<u8>().ok()).is_some_and(|n| n >= 3)))
}
/// Uygulamadan doğrudan açılabilen türler. Listede olmayan her şey yalnızca kaydedilebilir.
pub fn can_open(name: &str) -> bool {
    ["txt", "csv", "png", "jpg", "jpeg", "gif", "bmp", "tif", "tiff", "webp", "docx", "xlsx", "pptx", "odt", "ods", "odp", "mp3", "wav", "mp4", "mov", "json"].contains(&&ext(&safe_name(name))[..])
}
pub fn is_pdf(name: &str) -> bool { ext(name) == "pdf" }
pub fn looks_like_pdf(b: &[u8]) -> bool { b[..b.len().min(1024)].windows(5).any(|w| w == b"%PDF-") }
/// Boş olan ilk ad: `ad.pdf`, `ad (2).pdf` …
pub fn free_path(dir: &Path, name: &str) -> PathBuf {
    let (s, e) = (stem(name), name.strip_prefix(stem(name)).unwrap_or(""));
    (1..).map(|i| dir.join(if i == 1 { name.to_string() } else { format!("{s} ({i}){e}") })).find(|p| !p.exists()).unwrap()
}
/// Yolun tam ve sadeleşmiş hali; dosyanın var olması gerekmez.
pub fn resolve(p: impl AsRef<Path>) -> PathBuf {
    let full = std::path::absolute(p.as_ref()).unwrap_or_else(|_| p.as_ref().into());
    let mut out = PathBuf::new();
    for c in full.components() { match c { std::path::Component::ParentDir => { out.pop(); } std::path::Component::CurDir => {} c => out.push(c) } }
    out
}
/// Dosyanın boyu ve değişme anı; okunamıyorsa boş.
pub fn mark(p: &Path) -> String { fs::metadata(p).ok().and_then(|m| Some(format!("{}:{}", m.len(), m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_micros()))).unwrap_or_default() }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_from_documents_are_harmless() {
        for (a, b) in [("..\\..\\x.exe", "x.exe"), ("a/b/c.pdf", "c.pdf"), ("con.txt", "_con.txt"), ("COM1", "_COM1"), ("...", "ek"), ("a\u{202e}fdp.exe", "a_fdp.exe"), ("rapor. . ", "rapor"), (".gizli", "gizli"), ("contrat.pdf", "contrat.pdf")] { assert_eq!(safe_name(a), b) }
        let long = safe_name(&format!("{}.docx", "ş".repeat(300)));
        assert!(long.chars().count() == 150 && long.ends_with(".docx"));
        assert!(can_open("a.docx") && !can_open("a.docx.exe") && !can_open("a.exe ") && !can_open("a.lnk"));
    }
    #[test]
    #[cfg(windows)]
    fn foreign_mark_is_written_and_read() {
        let p = std::env::temp_dir().join(format!("medpdf-test-{}.txt", uuid()));
        fs::write(&p, "a").unwrap();
        assert!(!is_foreign(&p));
        mark_foreign(&p);
        assert!(is_foreign(&p) && fs::read(&p).unwrap() == b"a");
        fs::remove_file(&p).unwrap();
    }
    #[test]
    fn writing_replaces_whole_file() {
        let d = std::env::temp_dir().join(format!("medpdf-test-{}", uuid()));
        fs::create_dir(&d).unwrap();
        let p = d.join("a.pdf");
        write_atomic(&p, b"bir").unwrap();
        write_atomic(&p, b"iki").unwrap();
        assert_eq!((fs::read(&p).unwrap(), fs::read_dir(&d).unwrap().count()), (b"iki".to_vec(), 1));
        assert_eq!(base(&free_path(&d, "a.pdf")), "a (2).pdf");
        assert_eq!(resolve(d.join("x/../a.pdf")), p);
        fs::remove_dir_all(&d).unwrap();
    }
}
