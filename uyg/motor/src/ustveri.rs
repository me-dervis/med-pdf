//! Belgenin XMP üst verisi: başlık, yazar, konu ve anahtar sözcükler belge bilgileriyle aynı tutulur.
use crate::agac::{decoded, new_stream, stream};
use crate::aktar::esc;
use crate::oku::Dosya;
use crate::yaz::Nesneler;
use lopdf::Object;
use regex::Regex;
use std::collections::{BTreeMap, BTreeSet};

const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DC: &str = "http://purl.org/dc/elements/1.1/";
const PDF: &str = "http://ns.adobe.com/pdf/1.3/";
const XMP: &str = "http://ns.adobe.com/xap/1.0/";
/// Belge bilgisinin XMP'de durabileceği yerler.
const PLACES: [(&str, [(&str, &str); 3]); 4] = [
    ("Title", [(DC, "title"), (PDF, "Title"), (XMP, "Title")]), ("Author", [(DC, "creator"), (PDF, "Author"), (XMP, "Author")]),
    ("Subject", [(DC, "description"), (PDF, "Subject"), (XMP, "Description")]), ("Keywords", [(PDF, "Keywords"), (DC, "subject"), (XMP, "Keywords")])
];
/// Boş olmayan bilgilerin XMP karşılığı; `rdf`, `dc` ve `pdf` önekleri tanımlı olmalı.
pub fn tags(values: &[(&str, &str)]) -> String {
    values.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| {
        let (v, alt) = (esc(v), |tag: &str| format!("<{tag}><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></{tag}>", esc(v)));
        match *k { "Title" => alt("dc:title"), "Subject" => alt("dc:description"), "Author" => format!("<dc:creator><rdf:Seq><rdf:li>{v}</rdf:li></rdf:Seq></dc:creator>"), "Keywords" => format!("<pdf:Keywords>{v}</pdf:Keywords>"), _ => String::new() }
    }).collect()
}
/// Eski değerleri çıkarıp yenilerini yazar; ötekiler (PDF/A tanımı gibi) olduğu gibi kalır.
pub fn patch(xml: &str, values: &BTreeMap<String, String>) -> Option<String> {
    let prefixes = |uri: &str| -> Vec<String> { Regex::new(&format!(r#"xmlns:([\w.-]+)\s*=\s*["']{}["']"#, regex::escape(uri))).unwrap().captures_iter(xml).map(|c| c[1].to_string()).collect() };
    let mut s = xml.to_string();
    for (_, places) in PLACES.iter().filter(|p| values.contains_key(p.0)) {
        for (uri, name) in places { for p in prefixes(uri).into_iter().collect::<BTreeSet<_>>() {
            let t = regex::escape(&format!("{p}:{name}"));
            for re in [format!(r"<{t}(?:\s[^<>]*)?/>"), format!(r"(?s)<{t}(?:\s[^<>]*)?>.*?</{t}\s*>"), format!(r#"\s{t}\s*=\s*(?:"[^"]*"|'[^']*')"#)] { s = Regex::new(&re).unwrap().replace_all(&s, "").into_owned() }
        } }
    }
    let end = prefixes(RDF).iter().filter_map(|p| s.rfind(&format!("</{p}:RDF"))).max()?;
    let about = Regex::new(r#"\sabout\s*=\s*"([^"]*)"|:about\s*=\s*"([^"]*)""#).unwrap().captures(&s).and_then(|c| c.get(1).or(c.get(2)).map(|m| m.as_str().to_string())).unwrap_or_default();
    let list: Vec<(&str, &str)> = values.iter().map(|(k, v)| (&k[..], &v[..])).collect();
    s.insert_str(end, &format!("<rdf:Description xmlns:rdf=\"{RDF}\" rdf:about=\"{about}\" xmlns:dc=\"{DC}\" xmlns:pdf=\"{PDF}\">{}</rdf:Description>\n", tags(&list)));
    Some(s)
}
/// Dosyanın sonuna yeni üst veriyi ekler. Okunamayan ya da şifreli üst veri, eski değerler kalmasın diye belgeden çıkarılır. Belgede üst veri yoksa boş.
pub fn sync(pdf: &[u8], values: &BTreeMap<String, String>) -> Option<Vec<u8>> {
    let d = Dosya::scan(pdf)?;
    let new = Nesneler::after(d.last() as usize);
    let mut a = d.tree()?;
    let id = a.root().get(b"Metadata").ok()?.as_reference().ok()?;
    let old = stream(a.d.objects.get(&id)?)?;
    let fresh = if a.d.trailer.has(b"Encrypt") { None } else { std::str::from_utf8(&decoded(old)).ok().and_then(|x| patch(x, values)) };
    let touched = match fresh {
        Some(x) => {
            let mut head = old.dict.clone();
            for k in ["Filter", "DecodeParms", "Length", "DL"] { head.remove(k.as_bytes()); }
            a.d.objects.insert(id, Object::Stream(new_stream(head, x)));
            id
        }
        None => { a.root_mut().remove(b"Metadata"); a.d.trailer.get(b"Root").ok()?.as_reference().ok()? }
    };
    crate::imzala::add(pdf, &a, new, &BTreeSet::from([touched])).ok()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_values_leave_and_the_rest_stays() {
        let xml = format!(r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="{RDF}"><rdf:Description rdf:about="uuid:1" xmlns:q="{DC}" xmlns:pdf="{PDF}" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdf:Keywords="ESKI1" pdfaid:part="2"><q:title><rdf:Alt><rdf:li xml:lang="x-default">ESKI2</rdf:li></rdf:Alt></q:title><q:creator/><q:creator><rdf:Seq><rdf:li>ESKI3</rdf:li></rdf:Seq></q:creator><q:subject><rdf:Bag><rdf:li>ESKI4</rdf:li></rdf:Bag></q:subject><q:format>application/pdf</q:format></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>"#);
        let v = ["Title", "Author", "Subject", "Keywords"].map(|k| (k.to_string(), if k == "Subject" { String::new() } else { format!("Yeni <{k}> & ığ") })).into();
        let s = patch(&xml, &v).unwrap();
        assert!(!s.contains("ESKI") && s.contains(r#"pdfaid:part="2""#) && s.contains("<q:format>application/pdf") && s.contains("Yeni &lt;Title&gt; &amp; ığ"));
        assert_eq!((s.matches("about=\"uuid:1\"").count(), s.matches("dc:description").count(), s.matches("<pdf:Keywords>").count()), (2, 0, 1));
        // İkinci değişiklik öncekinin yerine geçer.
        let again = patch(&s, &BTreeMap::from([("Title".to_string(), "Son".to_string())])).unwrap();
        assert!(!again.contains("&lt;Title&gt;") && again.contains("&lt;Author&gt;") && again.contains("Son"));
        assert!(patch("<x/>", &v).is_none());
    }
}
