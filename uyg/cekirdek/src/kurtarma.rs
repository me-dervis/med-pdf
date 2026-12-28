//! Kaydedilmemiş değişikliklerin diskteki kopyaları. Belge kaydedilince ya da kapatılınca silinir.
use crate::dosya::write_atomic;
use crate::ileti::{Sonuc, hata};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Kayit { pub id: String, pub name: String, pub path: Option<String>, pub saved_at: i64 }
pub struct Kurtarma { dir: PathBuf }
fn valid(id: &str) -> bool { id.len() == 36 && id.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f' | b'-')) }
impl Kurtarma {
    pub fn new(dir: PathBuf) -> Kurtarma { Kurtarma { dir } }
    fn file(&self, id: &str, ext: &str) -> Sonuc<PathBuf> { if valid(id) { Ok(self.dir.join(format!("{id}.{ext}"))) } else { hata("Geçersiz kurtarma kimliği") } }
    pub fn write(&self, k: &Kayit, bytes: &[u8]) -> Sonuc<()> {
        fs::create_dir_all(&self.dir)?;
        write_atomic(&self.file(&k.id, "pdf")?, bytes)?;
        write_atomic(&self.file(&k.id, "json")?, &serde_json::to_vec(k).unwrap_or_default())
    }
    pub fn list(&self) -> Vec<Kayit> {
        let mut l: Vec<Kayit> = fs::read_dir(&self.dir).into_iter().flatten().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| serde_json::from_slice::<Kayit>(&fs::read(e.path()).ok()?).ok()).filter(|k| valid(&k.id) && self.dir.join(format!("{}.pdf", k.id)).exists()).collect();
        l.sort_by_key(|k| -k.saved_at);
        l
    }
    pub fn read(&self, id: &str) -> Sonuc<Vec<u8>> { Ok(fs::read(self.file(id, "pdf")?)?) }
    pub fn remove(&self, id: &str) -> Sonuc<()> { for e in ["json", "pdf"] { let _ = fs::remove_file(self.file(id, e)?); } Ok(()) }
}
