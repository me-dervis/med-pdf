//! Belge karşılaştırma ve toplu işlem.
use super::baglam::{Baglam, Cikti, plus, read, report};
use super::liste::{clean_steps, find};
use crate::belge::{Ac, Belge};
use crate::dosya::{base, free_path, resolve};
use crate::ileti::{Sonuc, hata};
use crate::nesne;
use crate::surec::durduruldu;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id { "compare" => compare(c), "batch" => batch(c), _ => return None }) }
fn compare(c: &Baglam) -> Cikti {
    let (p, now) = (c.file()?, c.doc()?.version());
    let r = c.work("compare", crate::dizi![nesne!{ "bytes": read(&p)?, "password": c.str("password"), "name": base(&p) }, nesne!{ "bytes": now.bytes, "password": now.password, "name": c.doc()?.name() }, c.on("look"), c.on("mark")])
        .map_err(|e| if e.message.contains("parolayla korunuyor") { "Eski belge parolalı. Parolasını yaz.".into() } else { e })?;
    let out = json!({ "report": r.v["report"] });
    Ok(Some(match r.get("marked").bytes() { Ok(b) => plus(c.open(&format!("{} - farklar.pdf", c.base()?), b)?, out), Err(_) => out }))
}
/// Dosyada yapacak iş bulamayan adımların iletileri: adım atlanır, dosyanın kalan adımları yapılır.
const NOTHING: [&str; 3] = ["Bu sayfalarda MED-PDF ile eklenmiş böyle bir içerik yok.", "Bu belgede dışa aktarılacak not yok.", "Bu belgede form alanı yok."];
/// Adımları her dosyaya sırayla uygular. Bir dosyadaki hata ötekileri durdurmaz.
fn batch(c: &Baglam) -> Cikti {
    let steps = clean_steps(&serde_json::from_str(&c.str("steps")).map_err(|_| "Geçersiz işlem.")?, true);
    let mut files: Vec<PathBuf> = vec![];
    for f in c.files().iter().map(resolve) { if !files.contains(&f) { files.push(f) } }
    if steps.is_empty() { return hata("En az bir adım ekle.") }
    if files.is_empty() { return hata("En az bir dosya ekle.") }
    let Some(folder) = c.folder("Sonuçlar nereye kaydedilsin?") else { return Ok(None) };
    let stop = Arc::new(AtomicBool::new(false));
    let _k = { let s = stop.clone(); c.ort.stoppable(move || s.store(true, Ordering::SeqCst)) };
    let halted = || if stop.load(Ordering::SeqCst) { Err(durduruldu()) } else { Ok(()) };
    let (mut lines, mut good) = (vec![], 0);
    let safe = if files.iter().any(|f| f.parent() == Some(&resolve(&folder))) { " (özgün dosyalara dokunulmadı)" } else { "" };
    lines.push(json!({ "text": format!("Klasör: {}{safe}", folder.display()) }));
    for (i, path) in files.iter().enumerate() {
        let name = base(path);
        c.ort.tell(&format!("{} / {}: {name}", i + 1, files.len()), 100.0 * i as f64 / files.len() as f64);
        let one = |doc: &Arc<Belge>| -> Sonuc<String> {
            let (mut told, mut wrote) = (vec![], 0);
            for s in &steps {
                halted()?;
                let q = Baglam::quiet(c.app, doc.clone(), s["values"].clone(), &folder);
                let id = s["tool"].as_str().unwrap_or("");
                let r = match super::run(id, &q) {
                    Err(e) if NOTHING.contains(&&e.message[..]) => { told.push(format!("“{}” adımı atlandı: {}", find(id).map_or(id, |t| &t.name), e.message.trim_end_matches('.'))); continue }
                    r => r?
                };
                wrote += q.wrote.load(Ordering::Relaxed);
                if let Some(m) = r.as_ref().and_then(|r| r["message"].as_str()).filter(|m| !m.is_empty()) { told.push(m.to_string()) }
            }
            halted()?;
            let mut out = String::new();
            if doc.dirty() { let to = free_path(&folder, &name); out = base(&to); doc.save(&to, &out)?; }
            Ok(format!("{name}{}: {}{}", if !out.is_empty() && out != name { format!(" ({out} adıyla)") } else { String::new() }, if told.is_empty() { "tamam".into() } else { told.join(". ") }, if out.is_empty() && wrote == 0 { ". Değişiklik olmadığı için kopya yazılmadı" } else { "" }))
        };
        let doc = read(path).and_then(|bytes| Belge::open(c.ort, Ac { name: name.clone(), path: Some(path.clone()), bytes, password: c.str("password"), ..Default::default() }, None));
        let r = doc.and_then(|d| { let r = one(&d); d.close(); r });
        match r {
            Ok(text) => { good += 1; lines.push(json!({ "text": text, "state": "ok" })) }
            Err(e) if e.code == "DURDU" || halted().is_err() => { lines.push(json!({ "text": format!("{name} ve sonrası durduruldu"), "state": "bad" })); break }
            Err(e) => lines.push(json!({ "text": format!("{name}: {}", if e.code == "PASSWORD" { "Parolası bilinmiyor." } else { &e.message }), "state": "bad" }))
        }
    }
    report(Value::from(json!({ "title": format!("{good} / {} dosya tamamlandı", files.len()), "lines": lines })))
}
