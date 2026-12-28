//! Sayfa düzeni, topluca temizleme, onarma ve renk araçları.
use super::baglam::{Baglam, Cikti, message, plus, read};
use super::belge_disi::write_all;
use super::sayfa::MM;
use crate::dosya::{base, ext, write_atomic};
use crate::ileti::{Sonuc, hata};
use crate::surec::Surum;
use crate::{dizi, nesne};
use serde_json::{Value, json};

pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "resize" => c.replace("Sayfa boyutu değişti", || c.work("resize", dizi![c.plain()?, json!(c.pages()?), c.str("paper"), c.num("margin")? * MM])?.bytes()),
    "onePage" => one_page(c),
    "booklet" => (|| Ok(Some(plus(c.open(&format!("{}-kitapcik.pdf", c.base()?), c.work("booklet", dizi![c.plain()?, c.str("paper")])?.bytes()?)?, json!({ "message": "Arkalı önlü, kısa kenardan çevirerek yazdır" })))))(),
    "dropBlank" => drop_blank(c), "recolor" => recolor(c), "overlayPdf" => overlay_pdf(c),
    "dropNotes" => c.replace("Notlar silindi", || c.work("dropNotes", dizi![c.plain()?])?.bytes()),
    "dropSignatures" => (|| if c.doc()?.signed() == 0 { message("Bu belgede imza yok") } else { c.replace("İmzalar kaldırıldı", || c.work("dropSignatures", dizi![c.plain()?])?.bytes()) })(),
    "dropImages" => bulk(c, "dropImages", "Bu belgede resim yok", "resim silindi"), "unlockForm" => bulk(c, "unlockForm", "Kilitli form alanı yok", "alanın kilidi açıldı"),
    "repair" => repair(c), "autoName" => auto_name(c), "splitPhotos" => split_photos(c),
    _ => return None
}) }
/// Değişen öge yoksa belgeye dokunmaz.
fn bulk(c: &Baglam, job: &str, none: &str, some: &str) -> Cikti {
    if !c.allowed()? { return Ok(None) }
    let r = c.work(job, dizi![c.plain()?])?;
    if r.v["count"] == 0 { return message(none) }
    let bytes = r.get("bytes").bytes()?;
    Ok(Some(json!({ "state": c.doc()?.replace(|| Ok(Surum { bytes, password: String::new() }))?, "message": format!("{} {some}", r.v["count"]) })))
}
fn one_page(c: &Baglam) -> Cikti {
    let wide = c.sizes()?.iter().map(|s| s.width).fold(0.0, f64::max);
    let r = c.open(&format!("{}-tek-sayfa.pdf", c.base()?), c.work("onePage", dizi![c.plain()?, c.num("gap")? * MM])?.bytes()?)?;
    let note = shrunk(wide, r["open"][0]["doc"]["info"]["pages"][0]["width"].as_f64().unwrap_or(wide));
    Ok(Some(match note { Some(m) => plus(r, json!({ "message": m })), None => r }))
}
/// PDF sayfası 14400 noktayı (yaklaşık 5 metre) geçemez; motor uzun belgeyi bu boya küçültür.
fn shrunk(from: f64, to: f64) -> Option<String> { (to < from - 0.5).then(|| format!("Bir PDF sayfası en çok 5 metre olabildiği için sayfalar %{} boyutuna küçültüldü", (100.0 * to / from).floor())) }
fn drop_blank(c: &Baglam) -> Cikti {
    let v = c.doc()?.version();
    let pages: Vec<usize> = c.work("blankPages", dizi![v.bytes, v.password, c.str("level") == "strict"])?.to()?;
    let n = pages.len();
    if n == 0 { return message("Boş sayfa bulunamadı") }
    if n == c.doc()?.page_count() { return hata("Bütün sayfalar boş görünüyor. Belge değiştirilmedi.") }
    let list = pages.iter().take(30).map(|p| (p + 1).to_string()).collect::<Vec<_>>().join(", ");
    if !c.confirm(format!("{n} boş sayfa silinsin mi?"), format!("Boş görünen sayfalar: {list}{}. Silinen sayfalar geri alınabilir.", if n > 30 { "…" } else { "" }), "Sil") { return Ok(None) }
    c.edit(json!({ "type": "delete", "pages": pages }), format!("{n} boş sayfa silindi"))
}
fn recolor(c: &Baglam) -> Cikti {
    let (pages, sizes) = (c.pages()?, c.sizes()?);
    // Aynı ölçüdeki sayfalar tek katmanı paylaşır.
    let mut keys: Vec<Value> = vec![];
    let map: Vec<Value> = pages.iter().map(|&p| {
        let k = json!({ "width": sizes[p].width, "height": sizes[p].height });
        let source = keys.iter().position(|x| *x == k).unwrap_or_else(|| { keys.push(k); keys.len() - 1 });
        json!({ "page": p, "source": source })
    }).collect();
    let r = c.work("wash", dizi![json!(keys), c.str("look")])?;
    let layer = |under: bool| nesne!{ "type": "overlay", "tag": "renk", "under": under, "pages": json!(map), "pdf": r.get(if under { "under" } else { "over" }) };
    c.edit(nesne!{ "type": "many", "edits": dizi![layer(true), layer(false)] }, "Renkler değişti")
}
fn overlay_pdf(c: &Baglam) -> Cikti {
    let files = c.files();
    let f = files.first().ok_or("Üstüne konacak PDF’yi seç.")?;
    let (pages, sizes) = (c.pages()?, c.sizes()?);
    let pdf = c.work("layerFrom", dizi![read(f)?, json!(pages.iter().map(|&p| json!({ "width": sizes[p].width, "height": sizes[p].height })).collect::<Vec<_>>())])?;
    let map: Vec<Value> = pages.iter().enumerate().map(|(i, p)| json!({ "page": p, "source": i })).collect();
    c.edit(nesne!{ "type": "overlay", "tag": "belge", "under": c.on("under"), "pages": json!(map), "pdf": pdf }, "Belge üst üste kondu")
}
fn repair(c: &Baglam) -> Cikti {
    let (mut open, mut lines) = (vec![], vec![]);
    let files = c.files();
    for f in &files {
        let name = base(f);
        let one = || -> Sonuc<(Value, String)> {
            let r = c.work("repair", dizi![read(f)?])?;
            let stem = if ext(&name) == "pdf" { &name[..name.len() - 4] } else { &name };
            Ok((c.open(&format!("{stem}-onarilan.pdf"), r.get("bytes").bytes()?)?["open"][0].clone(), format!("{name}: {} sayfa kurtarıldı. {}", r.v["pages"], r.v["way"].as_str().unwrap_or(""))))
        };
        match one() { Ok((o, text)) => { open.push(o); lines.push(json!({ "text": text, "state": "ok" })) } Err(e) => lines.push(json!({ "text": format!("{name}: {}", e.message), "state": "bad" })) }
    }
    lines.push(json!({ "text": "Özgün dosyalar değişmedi. Onarılan belgeyi kontrol edip kaydet.", "state": "info" }));
    Ok(Some(json!({ "report": { "title": format!("{} / {} dosya onarıldı", open.len(), files.len()), "lines": lines }, "open": open })))
}
fn auto_name(c: &Baglam) -> Cikti {
    let v = c.doc()?.version();
    let mut name = c.work("headline", dizi![v.bytes, v.password])?.str().to_string();
    if name.is_empty() { name = c.doc()?.info()["title"].as_str().filter(|t| t.contains(char::is_alphanumeric)).unwrap_or("").into() }
    if name.is_empty() { name = c.base()? }
    let Some(p) = c.save_as(&format!("{}.pdf", name.trim_end_matches(|c: char| c == '.' || c.is_whitespace())), "PDF belgesi", "pdf")? else { return Ok(None) };
    write_atomic(&p, &*c.doc()?.copy()?)?;
    message(format!("{} kaydedildi", base(&p)))
}
fn split_photos(c: &Baglam) -> Cikti {
    let v = c.doc()?.version();
    let files = c.work("splitPhotos", dizi![v.bytes, v.password, json!(c.pages()?), c.base()?])?.list();
    if files.is_empty() { return message("Ayrı duran fotoğraf bulunamadı") }
    let Some(dir) = c.folder(&format!("{} fotoğraf bulundu. Klasör seç", files.len())) else { return Ok(None) };
    write_all(&dir, &files)?;
    message(format!("{} fotoğraf kaydedildi", files.len()))
}
#[cfg(test)]
mod tests {
    use super::shrunk;
    #[test]
    fn shrinking_is_told() {
        assert_eq!((shrunk(595.28, 595.27), shrunk(595.0, 179.0)), (None, Some("Bir PDF sayfası en çok 5 metre olabildiği için sayfalar %30 boyutuna küçültüldü".into())));
    }
}
