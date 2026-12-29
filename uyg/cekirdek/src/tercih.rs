//! Tercihler, son dosyalar ve son oturum. Yazılamazsa uygulama çalışmayı sürdürür.
use crate::araclar::liste::clean_recipes;
use crate::dosya::write_atomic;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const MAX_RECENT: usize = 12;
/// Dosya elle değiştirilmiş ya da bozulmuş olabilir; tanınmayan her değerin yerine varsayılan gelir.
pub fn clean(o: &Value) -> Value {
    let one = |k: &str, all: &[Value], d: usize| all.iter().find(|x| o.get(k).is_some_and(|v| v == *x || (v.is_number() && v.as_f64() == x.as_f64()))).unwrap_or(&all[d]).clone();
    let hue = |k: &str, d: &str| o.get(k).and_then(Value::as_str).filter(|s| s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|c| c.is_ascii_hexdigit())).unwrap_or(d).to_string();
    let flag = |k: &str, d: bool| o.get(k).and_then(Value::as_bool).unwrap_or(d);
    let mut favourites: Vec<&str> = vec![];
    for s in o.get("favourites").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) { if s.encode_utf16().count() < 40 && !favourites.contains(&s) && favourites.len() < 100 { favourites.push(s) } }
    let words = |l: &[&str]| l.iter().map(|s| json!(s)).collect::<Vec<_>>();
    json!({
        "zoom": one("zoom", &[json!("fit"), json!("page"), json!(1)], 0), "layout": one("layout", &words(&["single", "double", "cover"]), 0),
        "remember": flag("remember", true), "reopen": flag("reopen", false), "autoUpdate": flag("autoUpdate", true), "spelling": flag("spelling", false), "formMemory": flag("formMemory", false),
        "favourites": favourites, "toolRow": flag("toolRow", true), "recipes": clean_recipes(o.get("recipes").unwrap_or(&Value::Null)),
        "paper": one("paper", &words(&["normal", "night", "sepia", "contrast", "custom"]), 0), "paperBack": hue("paperBack", "#fdf6e3"), "paperInk": hue("paperInk", "#22313a"),
        "author": o.get("author").and_then(Value::as_str).map_or(String::new(), |s| s.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(80).collect())
    })
}
fn clean_recent(v: &Value) -> Vec<Value> {
    v.as_array().into_iter().flatten().filter_map(|r| Some(json!({ "path": r.get("path")?.as_str()?, "name": r.get("name")?.as_str()?, "page": r.get("page").and_then(Value::as_u64).unwrap_or(0) }))).take(MAX_RECENT).collect()
}
fn page_in(recent: &[Value], path: &str) -> u64 { recent.iter().find(|r| r["path"] == path).and_then(|r| r["page"].as_u64()).unwrap_or(0) }
struct Ic { settings: Value, recent: Vec<Value>, session: Vec<String>, trusted: Vec<Value>, waiting: bool }
pub struct Tercih { file: PathBuf, ic: Mutex<Ic>, disk: Mutex<()> }
impl Tercih {
    pub fn load(file: PathBuf) -> Arc<Tercih> {
        let o: Value = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
        let settings = clean(o.get("settings").unwrap_or(&Value::Null));
        let on = |k: &str| settings[k] == true;
        let text = |t: &Value, k: &str| t.get(k).is_some_and(Value::is_string);
        Arc::new(Tercih { file, disk: Mutex::new(()), ic: Mutex::new(Ic {
            recent: if on("remember") { clean_recent(&o["recent"]) } else { vec![] },
            session: if on("reopen") { o["session"].as_array().into_iter().flatten().filter_map(|s| s.as_str().map(String::from)).collect() } else { vec![] },
            trusted: o["trusted"].as_array().into_iter().flatten().filter(|t| ["der", "id", "name"].iter().all(|k| text(t, k))).cloned().collect(),
            settings, waiting: false
        }) })
    }
    pub fn settings(&self) -> Value { self.ic.lock().unwrap().settings.clone() }
    pub fn on(&self, k: &str) -> bool { self.ic.lock().unwrap().settings[k] == true }
    pub fn recent(&self) -> Value { json!(self.ic.lock().unwrap().recent) }
    pub fn session(&self) -> Vec<String> { self.ic.lock().unwrap().session.clone() }
    /// Kullanıcının güvendiği sertifikalar. Pencere yalnızca adlarını görür; eklemek için onay gerekir.
    pub fn trusted(&self) -> Vec<Value> { self.ic.lock().unwrap().trusted.clone() }
    pub fn set(self: &Arc<Self>, v: &Value) -> Value {
        let s = clean(v);
        { let mut i = self.ic.lock().unwrap(); if s["remember"] != true { i.recent.clear() } if s["reopen"] != true { i.session.clear() } i.settings = s.clone() }
        self.flush();
        s
    }
    pub fn opened(self: &Arc<Self>, path: &str, name: &str) {
        if !self.on("remember") { return }
        // Eski sayfa aynı kilit altında okunur; arada değişen sayfa ezilmez.
        { let mut i = self.ic.lock().unwrap(); let page = page_in(&i.recent, path); i.recent.retain(|r| r["path"] != path); i.recent.insert(0, json!({ "path": path, "name": name, "page": page })); i.recent.truncate(MAX_RECENT) }
        self.later();
    }
    pub fn page_of(&self, path: &str) -> u64 { page_in(&self.ic.lock().unwrap().recent, path) }
    pub fn set_page(self: &Arc<Self>, path: &str, page: u64) {
        { let mut i = self.ic.lock().unwrap(); let Some(r) = i.recent.iter_mut().find(|r| r["path"] == path && r["page"] != page) else { return }; r["page"] = json!(page) }
        self.later();
    }
    /// Liste kilit altında alınır; aynı anda açılan belgelerden biri eski listeyle silinmez.
    pub fn set_session(self: &Arc<Self>, paths: impl FnOnce() -> Vec<String>) { if self.on("reopen") { { let mut i = self.ic.lock().unwrap(); i.session = paths() } self.later() } }
    pub fn clear_recent(&self) { self.ic.lock().unwrap().recent.clear(); self.flush() }
    pub fn set_trusted(&self, l: Vec<Value>) { self.ic.lock().unwrap().trusted = l; self.flush() }
    fn later(self: &Arc<Self>) {
        if std::mem::replace(&mut self.ic.lock().unwrap().waiting, true) { return }
        let me = self.clone();
        std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(800)); if me.ic.lock().unwrap().waiting { me.flush() } });
    }
    /// Bekleyen değişiklikleri hemen diske yazar.
    pub fn flush(&self) {
        let _one = self.disk.lock().unwrap();
        let v = { let mut i = self.ic.lock().unwrap(); i.waiting = false; json!({ "settings": i.settings, "recent": i.recent, "session": i.session, "trusted": i.trusted }) };
        if let Some(d) = self.file.parent() { let _ = std::fs::create_dir_all(d); }
        if let Err(e) = write_atomic(&self.file, v.to_string().as_bytes()) { eprintln!("Tercihler yazılamadı: {}", e.message) }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn broken_settings_become_defaults() {
        let d = clean(&Value::Null);
        assert_eq!(clean(&json!({ "zoom": 7, "paperInk": "red", "favourites": ["a", 3, "a"], "autoUpdate": "x" }))["zoom"], d["zoom"]);
        let s = clean(&json!({ "zoom": 1, "layout": "cover", "favourites": ["a", 3, "a"], "author": "  Ay  " }));
        assert_eq!((&s["zoom"], &s["layout"], &s["favourites"], &s["author"]), (&json!(1), &json!("cover"), &json!(["a"]), &json!("Ay")));
        assert_eq!(clean(&s), s);
    }
    /// Belge kaydedilirken kullanıcı sayfa değiştirirse yeni sayfa kaybolmaz.
    #[test]
    fn saving_keeps_a_page_set_meanwhile() {
        let dir = std::env::temp_dir().join(format!("medpdf-tercih-{}", std::process::id()));
        let t = Tercih::load(dir.join("t.json"));
        t.opened("a.pdf", "a.pdf");
        let stop = std::sync::atomic::AtomicBool::new(false);
        let lost = std::thread::scope(|s| {
            s.spawn(|| while !stop.load(std::sync::atomic::Ordering::Relaxed) { t.opened("a.pdf", "a.pdf") });
            let lost = (1..=100_000).filter(|n| { t.set_page("a.pdf", *n); t.page_of("a.pdf") != *n || t.page_of("a.pdf") != *n }).count();
            stop.store(true, std::sync::atomic::Ordering::Relaxed);
            lost
        });
        assert_eq!(lost, 0);
        t.flush();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
