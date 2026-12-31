//! Dışa aktarma, başka dosyalardan PDF ve e-posta.
use super::baglam::{Baglam, Cikti, message, plus, read};
use super::sayfa::encode_part;
use crate::dizi;
use crate::dosya::{base, ext, free_path, safe_name, stem, uuid, write_atomic};
use crate::ileti::{Bayt, Deger, Sonuc, hata, sayi};
use crate::ofis::{office_to_pdf, outlook_draft};
use crate::pencere::{Hedef, WebSecenek};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;

fn label(f: &str) -> &str { match f { "docx" => "Word belgesi", "xlsx" => "Excel tablosu", "pptx" => "PowerPoint sunusu", "html" => "Web sayfası", "rtf" => "Zengin metin", "txt" => "Düz yazı", "csv" => "CSV tablosu", "md" => "Markdown", _ => "XML" } }
/// Aynı adda dosya varsa üstüne yazmaz, numara ekler.
pub fn write_all(dir: &Path, files: &[Deger]) -> Sonuc<()> { for f in files { write_atomic(&free_path(dir, &safe_name(f.get("name").str())), &*f.get("bytes").bytes()?)? } Ok(()) }
const PAPER: WebSecenek = WebSecenek { landscape: false, background: true, whole: false };

/// Metin dosyasının yazımı: UTF-8, UTF-16 ya da eski Türkçe kod sayfası.
pub fn decode_text(b: &[u8]) -> String {
    if b.starts_with(&[0xff, 0xfe]) { return encoding_rs::UTF_16LE.decode(b).0.into() }
    match std::str::from_utf8(b) { Ok(s) => s.trim_start_matches('\u{feff}').into(), Err(_) => encoding_rs::WINDOWS_1254.decode(b).0.into() }
}
/// Cümlenin noktası ve adresin içinde açılmamış ayraç adrese katılmaz.
fn address(mut u: &str) -> &str {
    loop {
        let open = |a, b| u.matches(a).count() < u.matches(b).count();
        if !(u.ends_with(['.', ',', ';', ':', '!', '?', '\'', '"', '’', '”', '*', '_', '~', '|']) || u.ends_with(')') && open('(', ')') || u.ends_with(']') && open('[', ']')) { return u }
        u = &u[..u.len() - u.chars().last().map_or(0, char::len_utf8)];
    }
}
pub fn markdown_page(title: &str, folder: &str, text: &str) -> String {
    use pulldown_cmark::{CowStr, Event, LinkType, Options, Parser, Tag, TagEnd, TextMergeStream, html};
    let (mut body, bare, mut inside) = (String::new(), regex::Regex::new(r"\bhttps?://[^\s<>]+").unwrap(), 0);
    // Yazıda çıplak duran adresler de bağlantı olur; var olan bağlantı ve kod bloğu olduğu gibi kalır.
    html::push_html(&mut body, TextMergeStream::new(Parser::new_ext(text, Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS)).flat_map(|e| {
        match &e { Event::Start(Tag::Link { .. } | Tag::Image { .. } | Tag::CodeBlock(_)) => inside += 1, Event::End(TagEnd::Link | TagEnd::Image | TagEnd::CodeBlock) => inside -= 1, _ => {} }
        let Event::Text(t) = &e else { return vec![e] };
        if inside > 0 { return vec![e] }
        let (mut out, mut at) = (vec![], 0);
        let plain = |s: &str| Event::Text(CowStr::from(s.to_string()));
        for m in bare.find_iter(t) {
            let u = address(m.as_str());
            out.extend([plain(&t[at..m.start()]), Event::Start(Tag::Link { link_type: LinkType::Autolink, dest_url: u.to_string().into(), title: "".into(), id: "".into() }), plain(u), Event::End(TagEnd::Link)]);
            at = m.start() + u.len();
        }
        out.push(plain(&t[at..]));
        out
    }));
    format!(r#"<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>{}</title><base href="{folder}"><style>body{{font:11pt/1.55 "Segoe UI",Arial,sans-serif;color:#1a1a1a}}h1,h2,h3{{line-height:1.25;break-after:avoid}}code,pre{{font-family:Consolas,monospace;font-size:9.5pt}}pre{{background:#f3f3f3;padding:10px;white-space:pre-wrap}}table{{border-collapse:collapse}}td,th{{border:1px solid #bbb;padding:5px 9px;text-align:left}}img{{max-width:100%}}blockquote{{margin:0;padding-left:14px;color:#555;border-left:1px solid #bbb}}</style></head><body>{body}</body></html>"#, title.replace(['<', '>', '&', '"'], ""))
}
/// Doğrudan indirilen PDF'in en büyük boyu (MB).
const EN_BUYUK: u64 = 200;
pub const YOK: &str = "Sayfa açılamadı: adres bulunamadı. Yazımını ve internet bağlantını denetle.";
pub const BAGLANTI: &str = "Sayfa açılamadı: siteyle bağlantı kurulamadı. Adresi ve internet bağlantını denetle.";
pub const SURE: &str = "Sayfa açılamadı: süre doldu. İnternet bağlantını denetle ya da biraz sonra yeniden dene.";
pub const SERTIFIKA: &str = "Sayfa açılamadı: sitenin güvenlik sertifikası geçersiz.";
pub const DONGU: &str = "Sayfa açılamadı: site başka adreslere yönlendiriyor ama açılan bir sayfa yok.";
pub const GENEL: &str = "Sayfa açılamadı. Adresi ve internet bağlantını denetle.";
pub const INDIRME: &str = "Bu adres bir sayfa değil, indirilen bir dosya. Dosyayı tarayıcınla indirip MED-PDF’te aç.";
pub fn empty_page(code: i32) -> String { match code { 404 | 410 => format!("Sayfa açılamadı: sitede böyle bir sayfa yok ({code})."), 401 | 403 => format!("Sayfa açılamadı: site bu sayfayı göstermeye izin vermiyor ({code})."), 400.. => format!("Sayfa açılamadı: site hata verdi ({code}). Biraz sonra yeniden dene."), _ => "Sayfa açılamadı: site boş yanıt verdi.".into() } }
pub enum Yanit { Pdf(Vec<u8>), Sayfa, Bos(i32) }
/// Adreste ne olduğuna bakar; PDF ise indirir. Çerez, oturum ve parola gönderilmez.
pub fn fetch(u: &str) -> Sonuc<Yanit> { fetch_up_to(u, EN_BUYUK << 20) }
fn fetch_up_to(u: &str, limit: u64) -> Sonuc<Yanit> {
    use std::io::Read;
    let mut u = url::Url::parse(u).map_err(|_| GENEL)?;
    if !matches!(u.scheme(), "http" | "https") { return hata(GENEL) }
    let _ = (u.set_username(""), u.set_password(None));
    let why = |e: ureq::Error| -> crate::ileti::Hata { match e { ureq::Error::HostNotFound => YOK, ureq::Error::Io(e) if e.to_string().contains("lookup address") || matches!(e.raw_os_error(), Some(11001 | 11004)) => YOK, ureq::Error::Timeout(_) => SURE, ureq::Error::TooManyRedirects | ureq::Error::RedirectFailed => DONGU, e if format!("{e:?}").to_ascii_lowercase().contains("cert") => SERTIFIKA, ureq::Error::ConnectionFailed | ureq::Error::Io(_) => BAGLANTI, ureq::Error::BodyExceedsLimit(_) => return format!("Bu adresteki PDF {} MB’tan büyük. Tarayıcınla indirip MED-PDF’te aç.", limit >> 20).into(), _ => GENEL }.into() };
    let r = crate::guncelle::agent(u.as_str()).get(u.as_str()).config().http_status_as_error(false).timeout_global(Some(std::time::Duration::from_secs(180))).build().call().map_err(why)?;
    let code = r.status().as_u16() as i32;
    let pdf = code < 400 && r.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("application/pdf"));
    let head = |k: &str| r.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    if !pdf && code < 400 && code != 204 && (head("content-disposition").trim_start().starts_with("attachment") || ["application/zip", "application/octet-stream", "application/vnd.", "application/msword", "application/x-"].iter().any(|t| head("content-type").starts_with(t))) { return hata(INDIRME) }
    if !pdf { return Ok(if r.into_body().into_reader().read(&mut [0]).is_ok_and(|n| n == 0) { Yanit::Bos(code) } else { Yanit::Sayfa }) }
    let b = r.into_body().into_with_config().limit(limit).read_to_vec().map_err(why)?;
    if !b[..b.len().min(1024)].windows(4).any(|w| w == b"%PDF") { return hata("Bu adresteki dosya geçerli bir PDF değil.") }
    Ok(Yanit::Pdf(b))
}
/// Yazılamayan harfleri söyleyen ileti.
fn unwritten(chars: &str) -> String {
    let n = chars.chars().count();
    if n == 0 { return String::new() }
    let more = if n > 12 { format!(" ve {} harf daha", n - 12) } else { String::new() };
    format!("Şu harfler yazılamadı, yerlerine ? kondu: {}{more}", chars.chars().take(12).map(String::from).collect::<Vec<_>>().join(" "))
}
/// Düz yazıdan PDF ve varsa söylenecek söz. Uygulamanın yazı tipinde olmayan harfler (emoji, Arapça, Çince) sistemin yazı tipleriyle, kapalı pencerede dizilir.
pub fn text_pdf(c: &Baglam, t: &str) -> Sonuc<(Bayt, String)> {
    let t = t.replace("\r\n", "\n").replace('\r', "\n");
    let missing: String = c.work("unwritable", dizi![t.as_str()])?.to()?;
    if !missing.is_empty() {
        let page = c.ort.gecici.join(format!("medpdf-yazi-{}.html", uuid()));
        let body: String = t.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect::<String>().replace('&', "&amp;").replace('<', "&lt;");
        let r = std::fs::write(&page, format!(r#"<!doctype html><html lang="tr"><head><meta charset="utf-8"><style>body{{margin:0}}pre{{margin:0;font:11pt/14pt Arial,"Segoe UI",sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;tab-size:4}}</style></head><body><pre>
{body}</pre></body></html>"#)).map_err(crate::ileti::Hata::from).and_then(|_| c.ort.pencere.web_pdf(&Hedef::Dosya(page.clone()), PAPER));
        let _ = std::fs::remove_file(&page);
        if let Ok(b) = r { return Ok((Arc::new(b), String::new())) }
    }
    Ok((c.work("textToPdf", dizi![t])?.bytes()?, unwritten(&missing)))
}
/// Düz yazı dışındaki dosyayı PDF'e çevirir.
pub fn any_to_pdf(c: &Baglam, p: &Path) -> Sonuc<Bayt> {
    let e = ext(&base(p));
    match &e[..] {
        "html" | "htm" => Ok(Arc::new(c.ort.pencere.web_pdf(&Hedef::Dosya(p.into()), PAPER)?)),
        "md" => {
            // Markdown, betik ve internet erişimi kapalı pencerede dizilir; resimler belgenin kendi klasöründen gelir.
            let dir = c.ort.gecici.join(format!("medpdf-md-{}", uuid()));
            std::fs::create_dir_all(&dir)?;
            let page = dir.join("belge.html");
            let folder = p.parent().and_then(|d| url::Url::from_directory_path(d).ok()).map(String::from).unwrap_or_default();
            let r = std::fs::write(&page, markdown_page(&base(p), &folder, &decode_text(&read(p)?))).map_err(Into::into).and_then(|_| c.ort.pencere.web_pdf(&Hedef::Dosya(page), PAPER));
            let _ = std::fs::remove_dir_all(&dir);
            Ok(Arc::new(r?))
        }
        _ => Ok(Arc::new(office_to_pdf(c.ort, p)?))
    }
}
pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "export" => export(c), "exportImages" => export_images(c), "extractImages" => extract_images(c), "fromFile" => from_file(c), "fromWeb" => from_web(c), "mail" => mail(c),
    _ => return None
}) }
fn export(c: &Baglam) -> Cikti {
    let (format, pages, d) = (c.str("format"), c.pages()?, c.doc()?);
    let Some(p) = c.save_as(&format!("{}.{format}", c.base()?), label(&format), &format)? else { return Ok(None) };
    let (v, title) = (d.version(), d.info()["title"].as_str().filter(|t| !t.is_empty()).map_or(c.base()?, String::from));
    write_atomic(&p, &*c.work("exportText", dizi![v.bytes, v.password, json!(pages), format, json!({ "title": title, "comma": c.str("comma") != "dot" })])?.bytes()?)?;
    message(format!("{} kaydedildi", base(&p)))
}
fn export_images(c: &Baglam) -> Cikti {
    let pages = c.pages()?;
    let Some(dir) = c.folder("Görüntülerin kaydedileceği klasörü seç") else { return Ok(None) };
    let v = c.doc()?.version();
    let files = c.work("exportImages", dizi![v.bytes, v.password, json!(pages), c.str("format"), sayi(c.num("dpi")?), c.base()?])?.list();
    write_all(&dir, &files)?;
    message(format!("{} dosya kaydedildi", files.len()))
}
fn extract_images(c: &Baglam) -> Cikti {
    let v = c.doc()?.version();
    let files = c.work("extractImages", dizi![v.bytes, v.password, c.base()?])?.list();
    if files.is_empty() { return message("Bu belgede resim yok") }
    let Some(dir) = c.folder(&format!("{} resim bulundu. Klasör seç", files.len())) else { return Ok(None) };
    write_all(&dir, &files)?;
    message(format!("{} resim kaydedildi", files.len()))
}
fn from_file(c: &Baglam) -> Cikti {
    let mut notes = vec![];
    let open = c.files().iter().map(|f| {
        let (b, note) = if ext(&base(f)) == "txt" { text_pdf(c, &decode_text(&read(f)?))? } else { (any_to_pdf(c, f)?, String::new()) };
        if !note.is_empty() { notes.push(note) }
        Ok(c.open(&format!("{}.pdf", stem(&base(f))), b)?["open"][0].clone())
    }).collect::<Sonuc<Vec<_>>>()?;
    let r = json!({ "open": open });
    Ok(Some(if notes.is_empty() { r } else { plus(r, json!({ "message": notes.join(" ") })) }))
}
fn from_web(c: &Baglam) -> Cikti {
    let mut u = c.str("url").trim().to_string();
    if !regex::Regex::new(r"^[A-Za-z0-9_]+:").unwrap().is_match(&u) { u = format!("https://{u}") }
    let Ok(a) = url::Url::parse(&u) else { return hata("Bu adres geçerli değil.") };
    if !matches!(a.scheme(), "http" | "https") { return hata("Adres http:// ya da https:// ile başlamalı.") }
    let b = c.ort.pencere.web_pdf(&Hedef::Adres(a.to_string()), WebSecenek { landscape: c.on("landscape"), background: c.on("background"), whole: c.on("whole") })?;
    Ok(Some(c.open(&format!("{}.pdf", a.host_str().unwrap_or("sayfa")), Arc::new(b))?))
}
fn mail(c: &Baglam) -> Cikti {
    // Testler kullanıcının gerçek e-posta uygulamasını açmasın.
    if c.ort.deneme { return message("Deneme sırasında e-posta açılmaz") }
    let dir = c.ort.gecici.join("medpdf-eposta").join(uuid());
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(safe_name(&c.doc()?.name()));
    write_atomic(&file, &*c.doc()?.copy()?)?;
    if outlook_draft(&file, &c.base()?) { return message("Outlook’ta taslak açıldı. Göndermek sana kalıyor") }
    c.ort.pencere.show_in_folder(&file);
    c.ort.pencere.open_url(&format!("mailto:?subject={}", encode_part(&c.base()?)));
    message("E-posta uygulaman açıldı. Belgeyi, açılan klasörden iletiye sürükle")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_files_are_read_in_their_own_encoding() {
        assert_eq!((decode_text("ş".as_bytes()), decode_text(&[0xfe]), decode_text(&[0xff, 0xfe, 0x5f, 1])), ("ş".into(), "ş".into(), "ş".into()));
        let p = markdown_page("<a>", "file:///x/", "# B\n\n| a | b |\n|---|---|\n| 1 | ~~2~~ |");
        let l = markdown_page("a", "", "Bak (https://a.b/c_d?x=1&y=2). [ad](https://e.f) <https://g.h>\n\n`https://k.l`\n\n    https://m.n");
        assert!(l.contains(r#"Bak (<a href="https://a.b/c_d?x=1&amp;y=2">https://a.b/c_d?x=1&amp;y=2</a>). <a href="https://e.f">ad</a> <a href="https://g.h">https://g.h</a>"#) && l.matches("<a ").count() == 3, "{l}");
        assert!(p.contains("<title>a</title>") && p.contains("<h1>B</h1>") && p.contains("<td>1</td><td><del>2</del></td>"));
    }
    #[test]
    fn an_address_is_downloaded_only_when_it_is_a_pdf() {
        use std::io::{BufRead, BufReader, Write};
        let s = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let root = format!("127.0.0.1:{}", s.local_addr().unwrap().port());
        std::thread::spawn(move || for c in s.incoming() {
            let mut c = c.unwrap();
            let l: Vec<String> = BufReader::new(c.try_clone().unwrap()).lines().map(|l| l.unwrap()).take_while(|l| !l.is_empty()).collect();
            let secret = l.iter().any(|l| { let l = l.to_ascii_lowercase(); l.starts_with("authorization") || l.starts_with("cookie") });
            let (head, body) = match l[0].split(' ').nth(1).unwrap() { "/pdf" if !secret => ("200 OK\r\ncontent-type: Application/PDF; x=1", "%PDF-1.4 deneme"), "/sahte" => ("200 OK\r\ncontent-type: application/pdf", "<html>"), "/dongu" => ("302 Found\r\nlocation: /dongu", ""), "/bos" => ("404 Not Found", ""), _ => ("401 Unauthorized\r\ncontent-type: text/html", "giriş") };
            let _ = write!(c, "HTTP/1.1 {head}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        });
        let go = |p: &str| fetch(&format!("http://{root}{p}"));
        let bad = |r: Sonuc<Yanit>| r.err().map(|e| e.message).unwrap_or_default();
        assert!(matches!(fetch(&format!("http://ad:parola@{root}/pdf")), Ok(Yanit::Pdf(b)) if b == b"%PDF-1.4 deneme"));
        assert!(matches!(go("/bos"), Ok(Yanit::Bos(404))) && matches!(go("/x"), Ok(Yanit::Sayfa)));
        assert_eq!(bad(go("/dongu")), DONGU);
        assert!(bad(go("/sahte")).contains("geçerli bir PDF değil"));
        assert!(bad(fetch_up_to(&format!("http://{root}/pdf"), 5)).contains("büyük"));
        assert_eq!(bad(fetch("http://127.0.0.1:1/")), BAGLANTI);
        assert_eq!(bad(fetch("http://yok.invalid/")), YOK);
        assert_eq!(bad(fetch("file:///C:/x.pdf")), GENEL);
    }
}
