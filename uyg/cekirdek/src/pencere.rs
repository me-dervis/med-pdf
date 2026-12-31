//! Çekirdeğin pencereden istedikleri. Uygulamada Tauri, testlerde sahte bir pencere karşılar.
use crate::belge::Belge;
use crate::ileti::Sonuc;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Clone, Copy, PartialEq)]
pub enum Tur { Soru, Uyari }
pub struct Soru<'a> { pub kind: Tur, pub message: String, pub detail: String, pub buttons: &'a [&'a str], pub default: usize, pub cancel: usize }
#[derive(Default)]
pub struct Secim<'a> { pub title: &'a str, pub many: bool, pub folder: bool, pub filter: Option<(&'a str, Vec<String>)> }
pub enum Pano { Resim { w: usize, h: usize, rgba: Vec<u8> }, Yazi(String), Bos }
pub enum Hedef { Adres(String), Dosya(PathBuf) }
#[derive(Clone, Copy)]
pub struct WebSecenek { pub landscape: bool, pub background: bool, pub whole: bool }

pub trait Pencere: Send + Sync {
    /// Basılan düğmenin sırası; pencere kapatılırsa `cancel`.
    fn ask(&self, q: &Soru) -> usize;
    /// Vazgeçilirse boş döner.
    fn pick(&self, s: &Secim) -> Vec<PathBuf>;
    fn save(&self, suggested: &str, filter: Option<(&str, &str)>) -> Option<PathBuf>;
    fn send(&self, channel: &str, v: &Value);
    fn open_path(&self, p: &Path) -> bool;
    fn open_url(&self, url: &str) -> bool;
    fn show_in_folder(&self, p: &Path);
    fn clipboard(&self) -> Pano;
    fn copy_image(&self, w: usize, h: usize, rgba: Vec<u8>) -> Sonuc<()>;
    fn web_pdf(&self, t: &Hedef, o: WebSecenek) -> Sonuc<Vec<u8>>;
    /// Windows yardımcısı yoksa kullanılan yazdırma yolu.
    fn print(&self, d: &Arc<Belge>) -> Sonuc<()>;
    /// Pencerenin Windows tutamacı; başka sistemde 0.
    fn handle(&self) -> i64 { 0 }
    fn enable(&self, _on: bool) {}
    fn full_screen(&self, on: bool);
    fn theme(&self, light: bool);
    fn close(&self);
    fn quit(&self);
    /// Çekirdeğin çözemediği resim türleri (AVIF, HEIC gibi) penceredeki tarayıcıya sorulur; sonuç PNG'dir.
    fn decode(&self, _bytes: &[u8]) -> Option<Vec<u8>> { None }
    /// Penceredeki odaklı alanı bırakır; yazılan son değer belgeye geçer.
    fn blur(&self) {}
    /// Açık yazı kutusundaki yazıyı arayüz belgeye işler; `false`, kullanıcı “Yazıya dön” dedi demektir. Arayüz takılmışsa beklenmez.
    fn written(&self) -> bool { true }
}
