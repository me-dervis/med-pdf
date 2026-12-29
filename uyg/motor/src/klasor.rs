//! Bir klasördeki bütün PDF'lerin içinde arar. İstenirse belgelerin yazısı saklanır ve sonraki aramalar hızlanır.
use crate::ara::{FindOptions, blank, find_all};
use crate::belge::{R, fail};
use crate::isler::{Env, open};
use crate::sira;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_FILES: usize = 5000;
const MAX_HITS: usize = 1000;
const MAX_SIZE: u64 = 500 << 20;
#[derive(Serialize)]
pub struct FolderHit { file: String, name: String, page: usize, text: String }
#[derive(Serialize)]
pub struct FolderResult { hits: Vec<FolderHit>, files: usize, unread: Vec<String>, more: bool }
#[derive(Serialize, Deserialize)]
struct Kept { time: f64, size: u64, pages: Vec<String> }

pub fn pdfs_in(folder: &Path, deep: bool) -> Vec<PathBuf> {
    fn go(dir: &Path, deep: bool, depth: usize, out: &mut Vec<PathBuf>) {
        let Ok(l) = fs::read_dir(dir) else { return };
        let mut l: Vec<_> = l.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e)).collect();
        l.sort_by(|a, b| sira::compare(&a.0, &b.0, true));
        for (name, e) in l {
            if out.len() >= MAX_FILES { return }
            let Ok(t) = e.file_type() else { continue };
            if t.is_file() && name.to_lowercase().ends_with(".pdf") { out.push(e.path()) } else if t.is_dir() && deep && depth < 20 { go(&e.path(), deep, depth + 1, out) }
        }
    }
    let mut out = vec![];
    go(&folder.components().collect::<PathBuf>(), deep, 0, &mut out);
    out
}
fn texts_of(env: &Env, file: &Path, cache: Option<&Path>) -> R<Vec<String>> {
    let gone = |_| crate::belge::PdfError { code: crate::belge::Kind::Failed, message: "Dosya okunamadı.".into() };
    let s = fs::metadata(file).map_err(gone)?;
    if s.len() > MAX_SIZE { return fail("Dosya çok büyük.") }
    let time = s.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    // Metnin çıkarılışı değişince sayı artırılır, eski kayıt kullanılmaz.
    let kept = cache.map(|c| c.join(format!("{}.2.json.gz", Sha256::digest(file.to_string_lossy().as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>())));
    // Yok ya da bozuksa yeniden okunur.
    if let Some(k) = kept.as_ref().and_then(|k| { let mut t = String::new(); flate2::read::GzDecoder::new(fs::File::open(k).ok()?).read_to_string(&mut t).ok()?; serde_json::from_str::<Kept>(&t).ok() }) && (k.time - time).abs() < 0.01 && k.size == s.len() { return Ok(k.pages) }
    let d = open(env.m, fs::read(file).map_err(gone)?, "")?;
    let pages: Vec<String> = (0..d.page_count()).map(|i| d.with_text(i, |page, tp| Ok(String::from_utf16_lossy(&d.chars(page, tp).0))).unwrap_or_default()).collect();
    let k = Kept { time, size: s.len(), pages };
    if let Some(f) = kept {
        // Saklanamaması aramayı durdurmaz.
        let _ = f.parent().map(fs::create_dir_all);
        let mut z = flate2::write::GzEncoder::new(vec![], flate2::Compression::default());
        if z.write_all(&serde_json::to_vec(&k).unwrap_or_default()).is_ok() && let Ok(b) = z.finish() { let _ = fs::write(f, b); }
    }
    Ok(k.pages)
}
/// Sonucun çevresindeki yazı.
pub fn snippet(text: &[u16], hit: &[(usize, usize)]) -> String {
    let a = hit[0].0;
    let b = if hit.len() > 1 { hit[hit.len() - 1].1 } else { a };
    let (mut from, mut to) = (a.saturating_sub(50), text.len().min(b.max(a) + 70));
    // İki birimlik harf ortasından kesilmez.
    let half = |i: usize| i < text.len() && (0xdc00..0xe000).contains(&text[i]);
    if half(from) { from += 1 }
    if half(to) { to -= 1 }
    let s = String::from_utf16_lossy(&text[from..to]);
    let s = s.split(blank).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    format!("{}{s}{}", if from > 0 { "…" } else { "" }, if to < text.len() { "…" } else { "" })
}
pub fn search_folder(env: &Env, folder: &str, query: &str, o: &FindOptions, deep: bool, cache: Option<&Path>) -> FolderResult {
    let root: PathBuf = Path::new(folder).components().collect();
    let files = pdfs_in(&root, deep);
    let mut r = FolderResult { hits: vec![], files: files.len(), unread: vec![], more: files.len() >= MAX_FILES };
    for (i, file) in files.iter().enumerate() {
        let name = file.strip_prefix(&root).unwrap_or(file).to_string_lossy().into_owned();
        env.progress(&name, 100.0 * i as f64 / files.len() as f64);
        let Ok(pages) = texts_of(env, file, cache) else { r.unread.push(name); continue };
        for (page, t) in pages.iter().enumerate() {
            let t: Vec<u16> = t.encode_utf16().collect();
            for h in find_all(&t, query, o, 20) {
                if r.hits.len() >= MAX_HITS { r.more = true; return r }
                r.hits.push(FolderHit { file: file.to_string_lossy().into_owned(), name: name.clone(), page, text: snippet(&t, &h) });
            }
        }
    }
    r
}
#[cfg(test)]
mod tests {
    #[test] fn snippet_does_not_split_a_letter() {
        // Kesim yerleri 😀 harflerinin tam ortasına gelir.
        let t: Vec<u16> = format!("{}ara{}", "😀".repeat(40), "😀".repeat(60)).encode_utf16().collect();
        for shift in 0..2 { let s = super::snippet(&t, &[(80 + shift, 82)]); assert!(!s.contains('\u{fffd}') && s.contains("😀"), "{s}") }
    }
}
