//! Belge süreci. Şimdilik yalnızca karşılaştırma kipi: bir PDF'ten okunan her şeyi JSON olarak yazar.
use motor::belge::{Belge, View};
use motor::pdfium;
use serde_json::{Value, json};
use std::sync::Arc;

fn hash(b: &[u8]) -> String { let mut h = 0x811c_9dc5u32; for &x in b { h = (h ^ x as u32).wrapping_mul(0x0100_0193) } format!("{}:{h:08x}", b.len()) }
fn or<T: serde::Serialize>(r: motor::belge::R<T>) -> Value { match r { Ok(v) => json!(v), Err(e) => json!({ "hata": e.message }) } }
fn picture(d: &Belge, i: usize, s: f64, v: View) -> Value { match d.render(i, s, v) { Ok(b) => json!([b.width, b.height, hash(&b.data)]), Err(e) => json!({ "hata": e.message }) } }
/// İlk kutuların ortasındaki satırlar.
fn lines(d: &Belge, i: usize) -> Value { match d.edit_page(i) { Ok(e) => json!(e.blocks.iter().take(12).map(|b| or(d.line_at(i, b.rect.x + b.rect.w / 2.0, b.rect.y + b.rect.h / 2.0))).collect::<Vec<_>>()), Err(e) => json!({ "hata": e.message }) } }
/// Her düzenlemeyi belgenin yeni açılmış bir kopyasına uygular; sonucu `<klasör>/<sıra>.pdf` olarak, hataları JSON dizisi olarak verir.
fn edits(a: &[String]) {
    let m = pdfium::open(std::path::Path::new(&a[0])).expect("pdfium");
    let bytes = Arc::new(std::fs::read(&a[1]).expect("dosya"));
    let list: Vec<motor::tel::Edit> = serde_json::from_str(&std::fs::read_to_string(&a[2]).expect("istek")).expect("istek");
    let out: Vec<Value> = list.iter().enumerate().map(|(i, e)| {
        let r = Belge::open(m, bytes.clone(), a.get(4).map_or("", |s| s)).and_then(|d| { d.edit(e)?; std::fs::write(format!("{}/{i}.pdf", a[3]), d.save(true)?).expect("yaz"); let n = d.page_count(); Ok((0..n).map(|p| or(d.marks(p))).collect::<Vec<_>>()) });
        or(r)
    }).collect();
    println!("{}", json!(out));
}
/// Her kayıtta yeniden üretilen rastgele `/ID [...]` atılır.
fn no_id(mut t: Vec<u8>) -> Vec<u8> {
    if let Some(a) = t.windows(3).position(|w| w == b"/ID") && t[a + 3..].iter().find(|c| !c.is_ascii_whitespace()) == Some(&b'[') && let Some(n) = t[a..].iter().position(|&c| c == b']') { t.drain(a..=a + n); }
    t
}
/// Büyük bir ayırma başarısız olunca süreç, nedenini belli eden kodla kapanır.
struct Bellek;
unsafe impl std::alloc::GlobalAlloc for Bellek {
    unsafe fn alloc(&self, l: std::alloc::Layout) -> *mut u8 { let p = unsafe { std::alloc::System.alloc(l) }; if p.is_null() { std::process::exit(motor::surec::EXIT_MEMORY) } p }
    unsafe fn alloc_zeroed(&self, l: std::alloc::Layout) -> *mut u8 { let p = unsafe { std::alloc::System.alloc_zeroed(l) }; if p.is_null() { std::process::exit(motor::surec::EXIT_MEMORY) } p }
    unsafe fn realloc(&self, p: *mut u8, l: std::alloc::Layout, n: usize) -> *mut u8 { let q = unsafe { std::alloc::System.realloc(p, l, n) }; if q.is_null() { std::process::exit(motor::surec::EXIT_MEMORY) } q }
    unsafe fn dealloc(&self, p: *mut u8, l: std::alloc::Layout) { unsafe { std::alloc::System.dealloc(p, l) } }
}
#[global_allocator]
static BELLEK: Bellek = Bellek;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.get(1).is_some_and(|x| x == "belge") { std::process::exit(motor::surec::run(std::path::Path::new(a.get(2).map_or("", |s| s)), a.get(3).and_then(|n| n.parse().ok()))) }
    if a.get(1).is_some_and(|x| x == "is") { std::process::exit(motor::surec::jobs(std::path::Path::new(a.get(2).map_or("", |s| s)))) }
    if a.get(1).is_some_and(|x| x == "imza") { std::process::exit(motor::surec::sign()) }
    if a.get(1).is_some_and(|x| x == "duzenle") { return edits(&a[2..]) }
    let [_, lib, file, word, pages, rest @ ..] = &a[..] else { eprintln!("kullanım: medpdf-motor <pdfium> <pdf> <aranan> <sayfa sayısı> [parola]"); std::process::exit(2) };
    let m = pdfium::open(std::path::Path::new(lib)).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(3) });
    let bytes = Arc::new(std::fs::read(file).expect("dosya"));
    let d = match Belge::open(m, bytes.clone(), rest.first().map_or("", |s| s)) { Ok(d) => d, Err(e) => { println!("{}", json!({ "hata": e.message })); return } };
    let n = d.page_count().min(pages.parse().unwrap_or(5));
    let crisp = View { crisp: true, ..Default::default() };
    let each: Vec<Value> = (0..n).map(|i| json!({ "text": or(d.text(i)), "chars": or(d.char_boxes(i)), "normal": picture(&d, i, 1.0, View::default()), "crisp": picture(&d, i, 1.25, crisp), "links": or(d.links(i)), "edit": or(d.edit_page(i)), "reading": or(d.reading(i)), "lines": lines(&d, i), "print": picture(&d, i, 1.0, View { printing: true, bare: true, ..Default::default() }) })).collect();
    let near = motor::ara::FindOptions { near: true, ..Default::default() };
    let mut out = json!({ "info": d.info(), "properties": d.properties(), "signatures": d.signatures().into_iter().map(|s| json!([s.byte_range, hash(&s.contents.0), s.sub_filter, s.reason, s.time, s.doc_mdp])).collect::<Vec<_>>(), "owner": d.is_owner(), "pageAttachments": d.page_attachments(0, n), "pages": each, "web": or(d.web_links(0, n)), "search": d.search(word, None, 2000, 0, n), "find": d.search(word, Some(near), 2000, 0, n) });
    if d.rotate(&[0], true).is_ok() { out["tail"] = json!(d.save_tail().map(|t| { let n = t.len(); format!("{n}:{}", hash(&no_id(t))) })); }
    println!("{out}");
}
