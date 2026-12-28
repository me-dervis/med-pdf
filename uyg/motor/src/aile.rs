//! Düzenlemede seçilebilen yazı tipleri. Bilgisayarda bulunan yaygın tipler kullanılır; bulunmazsa uygulamanın kendi yazı tipi vardır.
use crate::altkume::{Font, Harita};
use crate::yaz::{BOLD, REGULAR};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::OnceLock;

fn dirs() -> Vec<PathBuf> {
    if cfg!(windows) { vec![PathBuf::from(std::env::var("WINDIR").unwrap_or("C:/Windows".into())).join("Fonts")] }
    else if cfg!(target_os = "macos") { let mut d: Vec<PathBuf> = ["/System/Library/Fonts/Supplemental", "/Library/Fonts"].map(PathBuf::from).into(); d.extend(std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Fonts"))); d }
    else { ["/usr/share/fonts/truetype/liberation", "/usr/share/fonts/truetype/msttcorefonts", "/usr/share/fonts/liberation", "/usr/share/fonts/truetype/crosextra"].map(PathBuf::from).into() }
}
/// Düz, kalın, eğik, kalın eğik.
type Set = [&'static str; 4];
const FILES: [(&str, &[Set]); 9] = [
    ("Arial", &[["arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf"], ["Arial.ttf", "Arial Bold.ttf", "Arial Italic.ttf", "Arial Bold Italic.ttf"], ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "LiberationSans-BoldItalic.ttf"]]),
    ("Times New Roman", &[["times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"], ["Times New Roman.ttf", "Times New Roman Bold.ttf", "Times New Roman Italic.ttf", "Times New Roman Bold Italic.ttf"], ["LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf", "LiberationSerif-BoldItalic.ttf"]]),
    ("Calibri", &[["calibri.ttf", "calibrib.ttf", "calibrii.ttf", "calibriz.ttf"], ["Carlito-Regular.ttf", "Carlito-Bold.ttf", "Carlito-Italic.ttf", "Carlito-BoldItalic.ttf"]]),
    ("Courier New", &[["cour.ttf", "courbd.ttf", "couri.ttf", "courbi.ttf"], ["Courier New.ttf", "Courier New Bold.ttf", "Courier New Italic.ttf", "Courier New Bold Italic.ttf"], ["LiberationMono-Regular.ttf", "LiberationMono-Bold.ttf", "LiberationMono-Italic.ttf", "LiberationMono-BoldItalic.ttf"]]),
    ("Verdana", &[["verdana.ttf", "verdanab.ttf", "verdanai.ttf", "verdanaz.ttf"], ["Verdana.ttf", "Verdana Bold.ttf", "Verdana Italic.ttf", "Verdana Bold Italic.ttf"]]),
    ("Tahoma", &[["tahoma.ttf", "tahomabd.ttf", "", ""], ["Tahoma.ttf", "Tahoma Bold.ttf", "", ""]]),
    ("Georgia", &[["georgia.ttf", "georgiab.ttf", "georgiai.ttf", "georgiaz.ttf"], ["Georgia.ttf", "Georgia Bold.ttf", "Georgia Italic.ttf", "Georgia Bold Italic.ttf"]]),
    ("Segoe UI", &[["segoeui.ttf", "segoeuib.ttf", "segoeuii.ttf", "segoeuiz.ttf"]]),
    ("Trebuchet MS", &[["trebuc.ttf", "trebucbd.ttf", "trebucit.ttf", "trebucbi.ttf"], ["Trebuchet MS.ttf", "Trebuchet MS Bold.ttf", "Trebuchet MS Italic.ttf", "Trebuchet MS Bold Italic.ttf"]]),
];
const OWN: &str = "Arimo";
fn path_of(family: &str, k: usize) -> Option<PathBuf> {
    let sets = FILES.iter().find(|f| f.0 == family)?.1;
    sets.iter().filter(|s| !s[k].is_empty()).find_map(|s| dirs().into_iter().find(|d| d.join(s[0]).exists() && d.join(s[k]).exists()).map(|d| d.join(s[k])))
}
pub fn families() -> &'static [String] { static L: OnceLock<Vec<String>> = OnceLock::new(); L.get_or_init(|| FILES.iter().filter(|f| path_of(f.0, 0).is_some()).map(|f| f.0.to_string()).chain([OWN.into()]).collect()) }

pub struct Face { pub bytes: std::borrow::Cow<'static, [u8]>, map: Option<Harita>, /// Dosyası olmayan eğik yazı, harfleri yatırarak yapılır.
    pub slant: bool }
impl Face { pub fn has(&self, c: char) -> bool { c as u32 <= 0xffff && self.map.is_some_and(|m| m.find(Font(&self.bytes), c as u32) > 0) } }
thread_local! { static FACES: RefCell<HashMap<(String, bool, bool), Rc<Face>>> = RefCell::default(); }
pub fn face(family: &str, bold: bool, italic: bool) -> Rc<Face> {
    let key = (family.to_string(), bold, italic);
    if let Some(f) = FACES.with_borrow(|m| m.get(&key).cloned()) { return f }
    let make = |bytes: std::borrow::Cow<'static, [u8]>, slant| Rc::new(Face { map: Harita::new(Font(&bytes)), bytes, slant });
    let k = bold as usize;
    let own = [(k + if italic { 2 } else { 0 }, false), (k, italic)].into_iter().find_map(|(k, slant)| { let b = std::fs::read(path_of(family, k)?).ok()?; (Font(&b).tables().is_some() && Font(&b).embeddable()).then(|| make(b.into(), slant)) });
    let f = own.unwrap_or_else(|| make((if bold { BOLD } else { REGULAR }).into(), italic));
    FACES.with_borrow_mut(|m| m.insert(key, f.clone()));
    f
}
/// Belgedeki yazı tipinin yerine en yakın duran aile.
pub fn nearest(name: &str, flags: i32) -> String {
    let n: String = name.to_lowercase().chars().filter(char::is_ascii_lowercase).collect();
    let is = |l: &[&str]| l.iter().any(|x| n.contains(x));
    let want = if is(&["courier", "mono", "consol"]) || flags & 1 != 0 { "Courier New" } else if is(&["calibri", "carlito"]) { "Calibri" } else if is(&["verdana", "dejavu"]) { "Verdana" } else if is(&["tahoma"]) { "Tahoma" } else if is(&["segoe"]) { "Segoe UI" } else if is(&["trebuc"]) { "Trebuchet MS" } else if is(&["georgia"]) { "Georgia" }
        else if is(&["arial", "helvet", "sans", "arimo", "nimbussan", "roboto", "inter"]) { "Arial" } else if is(&["times", "serif", "roman", "garamond", "cambria", "minion", "palatino", "cmr", "lmroman"]) || flags & 2 != 0 { "Times New Roman" } else { "Arial" };
    let have = |f: &str| families().iter().any(|x| x == f);
    if have(want) { want } else if have("Arial") { "Arial" } else { OWN }.into()
}
