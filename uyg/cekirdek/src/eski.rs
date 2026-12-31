//! 0.21 ve öncesinden geçiş: arayüzün tarayıcı deposunda tuttuğu seçimler (imza görünümleri, zaman damgası adresleri, okuma hızı…) bir kez yeni pencereye taşınır.
use rusty_leveldb::{CompressorId, DB, LdbIterator, Options, compressor::SnappyCompressor};
use serde_json::{Map, Value};
use std::path::Path;

/// Seçimler yeni pencereye geçince bu dosya yazılır.
pub const GECTI: &str = "gecis.txt";

/// Eski depodaki anahtarlar. Depo yoksa ya da okunamazsa boştur; asıl klasöre dokunulmaz, kopyası okunur.
pub fn choices(veri: &Path, gecici: &Path) -> Map<String, Value> {
    let from = veri.join("Local Storage/leveldb");
    let tmp = gecici.join(format!("med-pdf-gecis-{}", crate::dosya::uuid()));
    let r = (|| {
        std::fs::create_dir_all(&tmp).ok()?;
        for e in std::fs::read_dir(from).ok()?.flatten() { if e.file_name() != "LOCK" { std::fs::copy(e.path(), tmp.join(e.file_name())).ok()?; } }
        read(&tmp)
    })().unwrap_or_default();
    let _ = std::fs::remove_dir_all(tmp);
    r
}
fn read(dir: &Path) -> Option<Map<String, Value>> {
    let o = Options { create_if_missing: false, compressor: SnappyCompressor::ID, ..Default::default() };
    let mut db = match DB::open(dir, o) { Ok(d) => d, Err(e) => { eprintln!("Eski depo okunamadı: {e:?}"); return None } };
    let mut it = db.new_iter().ok()?;
    let mut out = Map::new();
    while let Some((k, v)) = it.next() {
        let Some(k) = k.strip_prefix(b"_file://\0") else { continue };
        if let (Some(k), Some(v)) = (text(k), text(&v)) { out.insert(k, v.into()); }
    }
    Some(out)
}
/// İlk bayt yazımı söyler: 1 Latin-1, 0 UTF-16.
fn text(b: &[u8]) -> Option<String> {
    match b.split_first()? {
        (1, r) => Some(r.iter().map(|c| *c as char).collect()),
        (0, r) => String::from_utf16(&r.chunks_exact(2).map(|p| u16::from_le_bytes([p[0], p[1]])).collect::<Vec<_>>()).ok(),
        _ => None
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn old_store_is_read() {
        let veri = std::env::temp_dir().join(crate::dosya::uuid());
        let d = veri.join("Local Storage/leveldb");
        std::fs::create_dir_all(&d).unwrap();
        for e in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/ornek/eski-depo")).unwrap().flatten() { std::fs::copy(e.path(), d.join(e.file_name())).unwrap(); }
        let l = super::choices(&veri, &std::env::temp_dir());
        std::fs::remove_dir_all(veri).unwrap();
        assert_eq!(l["okuma-hizi"], "1.5");
        assert!(l["imza-gorunumleri"].as_str().unwrap().contains("Şefik ĞÜ"));
        assert!(super::choices(std::path::Path::new("yok"), &std::env::temp_dir()).is_empty());
    }
}
