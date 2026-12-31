//! Sayfa düzenini Word, Excel, PowerPoint, HTML, RTF ve düz yazı olarak yazar. Biçimler açık belgelenmiştir (ECMA-376, RTF 1.9).
use crate::belge::{Belge, Bitmap, R, View, fail, round};
use crate::icerik::{FORM, TEXT};
use crate::pdfium::H;
use crate::duzen::{Align, Block, Layout, Span, Style, layout, len16, png, text_of, trim};
use crate::isler::{Env, OutFile};
use crate::resim::{self, Resim};
use crate::tel::Bytes;
use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use std::ffi::c_ulong;
use std::fmt::Write;
use std::io::Write as _;
use std::sync::LazyLock;

pub type File = (String, Vec<u8>);
pub fn zip(files: Vec<File>) -> Vec<u8> {
    let (mut out, mut dir) = (vec![], vec![]);
    let count = files.len() as u16;
    for (name, raw) in files {
        let mut z = flate2::write::DeflateEncoder::new(vec![], flate2::Compression::default());
        let _ = z.write_all(&raw);
        let packed = z.finish().unwrap_or_default();
        let mut c = flate2::Crc::new();
        c.update(&raw);
        // Sürüm, bayraklar, yöntem, saat, tarih, sağlama, boylar ve ad uzunluğu iki başlıkta aynıdır.
        let mut same = vec![];
        for v in [20u16, 0x800, 8, 0, 0x21] { same.extend(v.to_le_bytes()) }
        for v in [c.sum(), packed.len() as u32, raw.len() as u32] { same.extend(v.to_le_bytes()) }
        same.extend((name.len() as u16).to_le_bytes()); same.extend([0, 0]);
        dir.extend(0x0201_4b50u32.to_le_bytes()); dir.extend(20u16.to_le_bytes()); dir.extend(&same); dir.extend([0; 10]); dir.extend((out.len() as u32).to_le_bytes()); dir.extend(name.as_bytes());
        out.extend(0x0403_4b50u32.to_le_bytes()); out.extend(&same); out.extend(name.as_bytes()); out.extend(packed);
    }
    let at = out.len() as u32;
    let size = dir.len() as u32;
    out.extend(dir);
    out.extend(0x0605_4b50u32.to_le_bytes()); out.extend([0; 4]); out.extend(count.to_le_bytes()); out.extend(count.to_le_bytes()); out.extend(size.to_le_bytes()); out.extend(at.to_le_bytes()); out.extend([0, 0]);
    out
}
pub fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() { match c { '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {} '&' => o += "&amp;", '<' => o += "&lt;", '>' => o += "&gt;", '"' => o += "&quot;", c => o.push(c) } }
    o
}
pub const XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
pub const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
type Link = (String, &'static str, String);
pub fn link(id: impl Into<String>, kind: &'static str, to: impl Into<String>) -> Link { (id.into(), kind, to.into()) }
pub fn rels(l: &[Link]) -> Vec<u8> { format!("{XML}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{}</Relationships>", l.iter().map(|(id, k, to)| format!("<Relationship Id=\"{id}\" Type=\"{REL}/{k}\" Target=\"{to}\"/>")).collect::<String>()).into_bytes() }
pub fn types(over: &[(String, String)]) -> Vec<u8> { format!("{XML}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Default Extension=\"jpg\" ContentType=\"image/jpeg\"/>{}</Types>", over.iter().map(|(p, t)| format!("<Override PartName=\"/{p}\" ContentType=\"application/vnd.openxmlformats-officedocument.{t}+xml\"/>")).collect::<String>()).into_bytes() }
pub fn tw(pt: f64) -> i64 { round(pt * 20.0) as i64 }
pub fn emu(pt: f64) -> i64 { round(pt * 12700.0) as i64 }
pub fn pic(id: usize, rel: &str, w: i64, h: i64) -> String { format!("<pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:nvPicPr><pic:cNvPr id=\"{id}\" name=\"Resim {id}\"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"{rel}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{w}\" cy=\"{h}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>") }
pub fn s(k: &str, v: impl Into<Vec<u8>>) -> File { (k.into(), v.into()) }

pub struct Sayi { pub value: f64, pub percent: bool, pub digits: usize }
/// "1.234,56" gibi metinleri sayıya çevirir. Kimlik ve telefon numarası gibi uzun ya da sıfırla başlayan diziler yazı kalır.
pub fn number_of(s: &str, comma: bool) -> Option<Sayi> {
    fn re(g: &str, d: &str) -> Regex { Regex::new(&format!(r"^(\(?[-−]?)([0-9]{{1,3}}(?:\{g}[0-9]{{3}})+|[0-9]+)(?:\{d}([0-9]+))?(\)?)\s*(%)?$|^%\s*([0-9]+)(?:\{d}([0-9]+))?$")).unwrap() }
    static TR: LazyLock<Regex> = LazyLock::new(|| re(".", ","));
    static EN: LazyLock<Regex> = LazyLock::new(|| re(",", "."));
    let (g, r) = if comma { ('.', &TR) } else { (',', &EN) };
    let m = r.captures(trim(s))?;
    let at = |i: usize| m.get(i).map(|x| x.as_str());
    let whole = at(2).or(at(6))?.replace(g, "");
    let part = at(3).or(at(7)).unwrap_or("");
    if (whole.len() > 1 && whole.starts_with('0')) || whole.len() + part.len() > 15 || (whole.len() > 9 && !at(2).is_some_and(|x| x.contains(g)) && part.is_empty()) { return None }
    let percent = at(5).is_some() || at(6).is_some();
    let sign = at(1).unwrap_or("");
    if sign.starts_with('(') != (at(4) == Some(")")) { return None }
    let v: f64 = format!("{whole}.{}", if part.is_empty() { "0" } else { part }).parse().ok()?;
    Some(Sayi { value: v * if sign.is_empty() { 1.0 } else { -1.0 } / if percent { 100.0 } else { 1.0 }, percent, digits: part.len() })
}
pub fn js(v: f64) -> String { if v == 0.0 { "0".into() } else { v.to_string() } }
pub fn xlsx(pages: &[Layout], comma: bool) -> Vec<u8> {
    fn col(n: usize) -> String { let mut o = if n >= 26 { col(n / 26 - 1) } else { String::new() }; o.push((b'A' + (n % 26) as u8) as char); o }
    let sheet = |p: &Layout| -> String {
        let mut rows: Vec<Vec<String>> = vec![];
        let mut wide: Vec<usize> = vec![];
        for (i, b) in p.blocks.iter().enumerate() { match b {
            Block::Table(t) => {
                if i > 0 { rows.push(vec![]) }
                rows.extend(t.rows.iter().cloned()); rows.push(vec![]);
                for r in &t.rows { for (i, c) in r.iter().enumerate() { if wide.len() <= i { wide.resize(i + 1, 9) } wide[i] = wide[i].max(len16(c) + 2).min(60) } }
            }
            Block::Para(p) => rows.push(vec![trim(&text_of(&p.spans)).into()]),
            Block::Image(_) => {}
        } }
        let mut o = format!("{XML}<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">");
        if p.blocks.iter().any(|b| matches!(b, Block::Table(t) if t.rtl)) { o += "<sheetViews><sheetView rightToLeft=\"1\" workbookViewId=\"0\"/></sheetViews>" }
        if !wide.is_empty() { o += "<cols>"; for (i, w) in wide.iter().enumerate() { let _ = write!(o, "<col min=\"{0}\" max=\"{0}\" width=\"{w}\" customWidth=\"1\"/>", i + 1); } o += "</cols>" }
        o += "<sheetData>";
        for (y, r) in rows.iter().enumerate().filter(|(_, r)| !r.is_empty()) {
            let _ = write!(o, "<row r=\"{}\">", y + 1);
            for (x, c) in r.iter().enumerate().filter(|(_, c)| !c.is_empty()) {
                let at = format!("{}{}", col(x), y + 1);
                let _ = match number_of(c, comma) {
                    Some(n) => { let k = if n.percent { 3 } else if n.digits == 2 || c.contains(if comma { '.' } else { ',' }) { if n.digits > 0 { 2 } else { 4 } } else { 0 }; write!(o, "<c r=\"{at}\" s=\"{k}\"><v>{}</v></c>", js(n.value)) }
                    None => write!(o, "<c r=\"{at}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", esc(c))
                };
            }
            o += "</row>";
        }
        o + "</sheetData></worksheet>"
    };
    let styles = format!("{XML}<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><fonts count=\"1\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts><fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills><borders count=\"1\"><border/></borders><cellStyleXfs count=\"1\"><xf/></cellStyleXfs><cellXfs count=\"5\"><xf/><xf/><xf numFmtId=\"4\" applyNumberFormat=\"1\"/><xf numFmtId=\"10\" applyNumberFormat=\"1\"/><xf numFmtId=\"3\" applyNumberFormat=\"1\"/></cellXfs></styleSheet>");
    let k = 1..=pages.len();
    let over: Vec<(String, String)> = [("xl/workbook.xml".into(), "spreadsheetml.sheet.main".into()), ("xl/styles.xml".into(), "spreadsheetml.styles".into())].into_iter().chain(k.clone().map(|i| (format!("xl/worksheets/s{i}.xml"), "spreadsheetml.worksheet".into()))).collect();
    let mut files = vec![s("[Content_Types].xml", types(&over)), s("_rels/.rels", rels(&[link("r1", "officeDocument", "xl/workbook.xml")])),
        s("xl/workbook.xml", format!("{XML}<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"{REL}\"><sheets>{}</sheets></workbook>", k.clone().map(|i| format!("<sheet name=\"Sayfa {i}\" sheetId=\"{i}\" r:id=\"r{i}\"/>")).collect::<String>())),
        s("xl/styles.xml", styles), s("xl/_rels/workbook.xml.rels", rels(&k.map(|i| link(format!("r{i}"), "worksheet", format!("worksheets/s{i}.xml"))).chain([link("s", "styles", "styles.xml")]).collect::<Vec<_>>()))];
    files.extend(pages.iter().enumerate().map(|(i, p)| (format!("xl/worksheets/s{}.xml", i + 1), sheet(p).into_bytes())));
    zip(files)
}

/// Her sayfa bir slayt: yazılar kutu, geri kalan her şey arka plan resmi.
pub fn pptx(pages: &[Layout], backs: Vec<Vec<u8>>) -> Vec<u8> {
    let ns = format!("xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"{REL}\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"");
    let (tw, th) = (pages[0].width, pages[0].height);
    let tree = |s: &str| format!("<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{s}</p:spTree></p:cSld>");
    let slide = |p: &Layout| -> String {
        let k = (tw / p.width).min(th / p.height);
        let mut id = 2;
        let mut texts = String::new();
        let mut put = |[x, y, w, h]: [f64; 4], paras: String, one: bool| { id += 1; let _ = write!(texts, "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"Yazı {id}\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap=\"{}\" lIns=\"0\" tIns=\"0\" rIns=\"0\" bIns=\"0\"><a:noAutofit/></a:bodyPr>{paras}</p:txBody></p:sp>", emu(x * k), emu(y * k), emu(w * k), emu(h * k), if one { "none" } else { "square" }); };
        let run = |s: &Span| format!("<a:r><a:rPr lang=\"tr-TR\" sz=\"{}\"{}{}><a:solidFill><a:srgbClr val=\"{}\"/></a:solidFill><a:latin typeface=\"Arial\"/></a:rPr><a:t>{}</a:t></a:r>", round(s.style.size * k * 100.0).clamp(100.0, 400_000.0), if s.style.bold { " b=\"1\"" } else { "" }, if s.style.italic { " i=\"1\"" } else { "" }, s.style.color, esc(&s.text));
        for b in &p.blocks { let r = b.rect(); match b {
            Block::Para(q) => put([r.x, r.y, r.w * 1.04 + 4.0, r.h], format!("<a:p><a:pPr algn=\"{}\"{}/>{}</a:p>", match q.align { Align::Left => "l", Align::Center => "ctr", Align::Right => "r" }, if q.rtl() { " rtl=\"1\"" } else { "" }, q.spans.iter().map(run).collect::<String>()), q.lines.len() == 1),
            Block::Table(t) => { let h = r.h / t.rows.len() as f64; for (y, row) in t.rows.iter().enumerate() { let mut x = if t.rtl { r.x + t.widths.iter().sum::<f64>() } else { r.x }; for (i, c) in row.iter().enumerate() { if t.rtl { x -= t.widths[i] } let at = x; if !t.rtl { x += t.widths[i] } if !c.is_empty() { put([at, r.y + h * y as f64, t.widths[i], h], format!("<a:p>{}{}</a:p>", if t.rtl { "<a:pPr algn=\"r\" rtl=\"1\"/>" } else { "" }, run(&Span { text: c.clone(), style: Style { size: (h * 0.7).min(11.0), bold: false, italic: false, color: "000000".into() } })), false) } } } }
            Block::Image(_) => {}
        } }
        format!("{XML}<p:sld {ns}>{}</p:sld>", tree(&format!("<p:pic><p:nvPicPr><p:cNvPr id=\"2\" name=\"Arka plan\"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed=\"r2\"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></p:spPr></p:pic>{texts}", emu(p.width * k), emu(p.height * k))))
    };
    let fill = "<a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill>";
    let colors: String = [("dk1", "000000"), ("lt1", "FFFFFF"), ("dk2", "143C2E"), ("lt2", "EEF3EF"), ("accent1", "2F6F55"), ("accent2", "DCB762"), ("accent3", "4F9E72"), ("accent4", "8A6D2B"), ("accent5", "35597A"), ("accent6", "A4483B"), ("hlink", "1F5FA8"), ("folHlink", "6B4C8A")].iter().map(|(k, v)| format!("<a:{k}><a:srgbClr val=\"{v}\"/></a:{k}>")).collect();
    let theme = format!("{XML}<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"MED-PDF\"><a:themeElements><a:clrScheme name=\"M\">{colors}</a:clrScheme><a:fontScheme name=\"M\"><a:majorFont><a:latin typeface=\"Arial\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/></a:majorFont><a:minorFont><a:latin typeface=\"Arial\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/></a:minorFont></a:fontScheme><a:fmtScheme name=\"M\"><a:fillStyleLst>{0}</a:fillStyleLst><a:lnStyleLst>{1}</a:lnStyleLst><a:effectStyleLst>{2}</a:effectStyleLst><a:bgFillStyleLst>{0}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>", fill.repeat(3), format!("<a:ln w=\"9525\">{fill}</a:ln>").repeat(3), "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3));
    let k = 1..=pages.len();
    let t = |a: &str, b: &str| (a.to_string(), b.to_string());
    let over: Vec<_> = [t("ppt/presentation.xml", "presentationml.presentation.main"), t("ppt/slideMasters/m.xml", "presentationml.slideMaster"), t("ppt/slideLayouts/l.xml", "presentationml.slideLayout"), t("ppt/theme/t.xml", "theme")].into_iter().chain(k.clone().map(|i| (format!("ppt/slides/s{i}.xml"), "presentationml.slide".into()))).collect();
    let mut files = vec![s("[Content_Types].xml", types(&over)), s("_rels/.rels", rels(&[link("r1", "officeDocument", "ppt/presentation.xml")])),
        s("ppt/presentation.xml", format!("{XML}<p:presentation {ns}><p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"m\"/></p:sldMasterIdLst><p:sldIdLst>{}</p:sldIdLst><p:sldSz cx=\"{}\" cy=\"{}\"/><p:notesSz cx=\"6858000\" cy=\"9144000\"/></p:presentation>", k.clone().map(|i| format!("<p:sldId id=\"{}\" r:id=\"r{i}\"/>", 255 + i)).collect::<String>(), emu(tw), emu(th))),
        s("ppt/_rels/presentation.xml.rels", rels(&[link("m", "slideMaster", "slideMasters/m.xml")].into_iter().chain(k.map(|i| link(format!("r{i}"), "slide", format!("slides/s{i}.xml")))).chain([link("t", "theme", "theme/t.xml")]).collect::<Vec<_>>())),
        s("ppt/slideMasters/m.xml", format!("{XML}<p:sldMaster {ns}>{}<p:clrMap bg1=\"lt1\" tx1=\"dk1\" bg2=\"lt2\" tx2=\"dk2\" accent1=\"accent1\" accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" accent6=\"accent6\" hlink=\"hlink\" folHlink=\"folHlink\"/><p:sldLayoutIdLst><p:sldLayoutId id=\"2147483649\" r:id=\"r1\"/></p:sldLayoutIdLst></p:sldMaster>", tree(""))),
        s("ppt/slideMasters/_rels/m.xml.rels", rels(&[link("r1", "slideLayout", "../slideLayouts/l.xml"), link("r2", "theme", "../theme/t.xml")])),
        s("ppt/slideLayouts/l.xml", format!("{XML}<p:sldLayout {ns} type=\"blank\">{}</p:sldLayout>", tree(""))), s("ppt/slideLayouts/_rels/l.xml.rels", rels(&[link("r1", "slideMaster", "../slideMasters/m.xml")])), s("ppt/theme/t.xml", theme)];
    for (i, (p, back)) in pages.iter().zip(backs).enumerate().map(|(i, x)| (i + 1, x)) { files.extend([(format!("ppt/slides/s{i}.xml"), slide(p).into_bytes()), (format!("ppt/slides/_rels/s{i}.xml.rels"), rels(&[link("r1", "slideLayout", "../slideLayouts/l.xml"), link("r2", "image", format!("../media/b{i}.jpg"))])), (format!("ppt/media/b{i}.jpg"), back)]) }
    zip(files)
}

fn joined<T>(l: &[T], by: &str, f: impl Fn(&T) -> String) -> String { l.iter().map(f).collect::<Vec<_>>().join(by) }
pub fn html(pages: &[Layout], title: &str) -> String {
    let span = |s: &Span| { let mut t = esc(&s.text); if s.style.bold { t = format!("<strong>{t}</strong>") } if s.style.italic { t = format!("<em>{t}</em>") } if s.style.color == "000000" { t } else { format!("<span style=\"color:#{}\">{t}</span>", s.style.color) } };
    let block = |b: &Block| match b {
        Block::Para(p) => { let t = if p.level > 0 { format!("h{}", p.level) } else { "p".into() }; format!("<{t}{}{}>{}</{t}>", if p.rtl() { " dir=\"rtl\"" } else { "" }, match p.align { Align::Left if p.rtl() => " style=\"text-align:left\"", Align::Right if p.rtl() => "", Align::Left => "", Align::Center => " style=\"text-align:center\"", Align::Right => " style=\"text-align:right\"" }, trim(&joined(&p.spans, "", span))) }
        Block::Table(t) => format!("<table{}>{}</table>", if t.rtl { " dir=\"rtl\"" } else { "" }, joined(&t.rows, "\n", |r| format!("<tr>{}</tr>", joined(r, "", |c| format!("<td>{}</td>", esc(c)))))),
        Block::Image(i) => format!("<img alt=\"\" width=\"{}\" src=\"data:image/png;base64,{}\">", round(i.rect.w * 4.0 / 3.0), STANDARD.encode(&i.png))
    };
    format!("<!doctype html>\n<html lang=\"tr\">\n<head>\n<meta charset=\"utf-8\">\n<title>{}</title>\n<style>body{{max-width:50rem;margin:2rem auto;padding:0 1rem;font:1rem/1.55 Arial,sans-serif}}table{{border-collapse:collapse;margin:1rem 0}}td{{border:1px solid #bbb;padding:.3rem .6rem;vertical-align:top}}img{{max-width:100%;height:auto}}section+section{{border-top:1px solid #ccc;margin-top:2rem;padding-top:1rem}}</style>\n</head>\n<body>\n{}\n</body>\n</html>\n", esc(title), joined(pages, "\n", |p| format!("<section>\n{}\n</section>", joined(&p.blocks, "\n", block))))
}
pub fn rtf(pages: &[Layout]) -> String {
    let t = |s: &str| s.chars().map(|c| match c as u32 { _ if matches!(c, '\\' | '{' | '}') => format!("\\{c}"), n if n < 128 => c.to_string(), _ => c.encode_utf16(&mut [0; 2]).iter().map(|u| format!("\\u{}?", *u as i16)).collect() }).collect::<String>();
    // Word, `\\pard` ile yönü sıfırlamaz.
    let turned = pages.iter().flat_map(|p| &p.blocks).any(|b| match b { Block::Para(q) => q.rtl(), Block::Table(q) => q.rtl, _ => false });
    let mut colors: Vec<String> = vec![];
    let mut body = String::new();
    for (i, p) in pages.iter().enumerate() {
        if i > 0 { body += "\\page\n" }
        for b in &p.blocks { let _ = match b {
            Block::Para(q) => {
                let _ = write!(body, "\\pard{}{}\\sa120 ", if q.rtl() { "\\rtlpar" } else if turned { "\\ltrpar" } else { "" }, match q.align { Align::Left => "\\ql", Align::Center => "\\qc", Align::Right => "\\qr" });
                for s in &q.spans { let k = colors.iter().position(|c| *c == s.style.color).unwrap_or_else(|| { colors.push(s.style.color.clone()); colors.len() - 1 }); let (z, b, i) = (round(s.style.size * 2.0), if s.style.bold { "\\b" } else { "" }, if s.style.italic { "\\i" } else { "" });
                    for (rtl, x) in if s.text.chars().any(crate::yon::rtl) { crate::yon::runs(&s.text, q.rtl()) } else { vec![(false, s.text.clone())] } { let _ = if rtl { write!(body, "{{\\ltrch\\fs{z}{b}{i}\\rtlch\\af0\\afs{z}{}{}\\cf{} {}}}", b.replace("\\b", "\\ab"), i.replace("\\i", "\\ai"), k + 1, t(&x)) } else { write!(body, "{{\\fs{z}{b}{i}\\cf{} {}}}", k + 1, t(&x)) }; } }
                write!(body, "\\par\n")
            }
            Block::Table(q) => {
                for r in &q.rows { let mut x = 0.0; let _ = writeln!(body, "\\trowd{}\\trgaph60 {}\n{}\\row", if q.rtl { "\\rtlrow" } else { "" }, q.widths.iter().map(|w| { x += w; format!("\\clbrdrt\\brdrs\\clbrdrl\\brdrs\\clbrdrb\\brdrs\\clbrdrr\\brdrs\\cellx{}", tw(x)) }).collect::<String>(), joined(r, " ", |c| if q.rtl { format!("\\pard\\rtlpar\\qr\\intbl\\fs20 {{\\rtlch\\af0\\afs20 {}}}\\cell", t(c)) } else { format!("\\pard\\intbl\\fs20 {}\\cell", t(c)) })); }
                write!(body, "\\pard\\par\n")
            }
            Block::Image(q) => writeln!(body, "\\pard{{\\pict\\pngblip\\picw{}\\pich{}\\picwgoal{}\\pichgoal{}\n{}}}\\par", q.pw, q.ph, tw(q.rect.w), tw(q.rect.h), q.png.iter().map(|b| format!("{b:02x}")).collect::<String>())
        }; }
    }
    let hex = |c: &str, i: usize| u8::from_str_radix(&c[i..i + 2], 16).unwrap_or(0);
    format!("{{\\rtf1\\ansi\\ansicpg1254\\deff0{{\\fonttbl{{\\f0\\fswiss Arial;}}}}{{\\colortbl;{}}}\n\\paperw{}\\paperh{}\\margl1100\\margr1100\\margt1100\\margb1100\\f0\n{body}}}", joined(&colors, "", |c| format!("\\red{}\\green{}\\blue{};", hex(c, 0), hex(c, 2), hex(c, 4))), tw(pages[0].width), tw(pages[0].height))
}
pub fn plain_text(pages: &[Layout]) -> String {
    joined(pages, "\r\n\r\n", |p| p.blocks.iter().flat_map(|b| match b { Block::Para(q) => vec![trim(&text_of(&q.spans)).to_string()], Block::Table(t) => t.rows.iter().map(|r| r.join("\t")).collect(), _ => vec![] }).collect::<Vec<_>>().join("\r\n"))
}
/// Ondalığı virgül olan belgede ayırıcı noktalı virgüldür; Türkçe Excel böyle açar.
pub fn csv(pages: &[Layout], comma: bool) -> String {
    let sep = if comma { ";" } else { "," };
    // Hücre başındaki = + - @, tablo programında formül olarak çalışmasın.
    let cell = |c: &String| { let v = if c.starts_with(['=', '+', '-', '@']) && number_of(c, comma).is_none() { format!("'{c}") } else { c.clone() }; if v.contains(['"', '\r', '\n']) || v.contains(sep) { format!("\"{}\"", v.replace('"', "\"\"")) } else { v } };
    let rows: Vec<Vec<String>> = pages.iter().flat_map(|p| &p.blocks).flat_map(|b| match b { Block::Table(t) => t.rows.clone(), Block::Para(q) => vec![vec![trim(&text_of(&q.spans)).into()]], _ => vec![] }).collect();
    joined(&rows, "\r\n", |r| joined(r, sep, cell)) + "\r\n"
}
pub fn markdown(pages: &[Layout]) -> String {
    static NUMBERED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]+)\. ").unwrap());
    static LISTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([-+#]) ").unwrap());
    let safe = |t: &str| t.chars().flat_map(|c| ["\\`*_[]<>".contains(c).then_some('\\'), Some(c)]).flatten().collect::<String>();
    let span = |s: &Span| {
        let t = trim(&s.text);
        if t.is_empty() { return s.text.clone() }
        let at = s.text.find(t).unwrap_or(0);
        let (b, i) = (if s.style.bold { "**" } else { "" }, if s.style.italic { "*" } else { "" });
        format!("{}{b}{i}{}{i}{b}{}", &s.text[..at], safe(t), &s.text[at + t.len()..])
    };
    let row = |r: &[String]| {
        let cell = |c: &String| { let t = safe(c).replace('|', "\\|"); let mut o = String::new(); let mut gap = false; for c in t.chars() { if crate::ara::blank(c) { if !gap { o.push(' ') } gap = true } else { o.push(c); gap = false } } o };
        format!("| {} |", joined(r, " | ", cell))
    };
    joined(pages, "\n\n---\n\n", |p| p.blocks.iter().filter_map(|b| match b {
        Block::Table(t) => Some([row(&t.rows[0]), row(&vec!["---".to_string(); t.rows[0].len()]).replace("\\", "")].into_iter().chain(t.rows[1..].iter().map(|r| row(r))).collect::<Vec<_>>().join("\n")),
        Block::Para(q) if q.level > 0 => Some(format!("{} {}", "#".repeat(q.level as usize), safe(trim(&text_of(&q.spans))))),
        Block::Para(q) => { let t = joined(&q.spans, "", span); let t = NUMBERED.replace(trim(&t), "$1\\. ").into_owned(); Some(LISTED.replace(&t, "\\$1 ").into_owned()) }
        Block::Image(_) => None
    }).collect::<Vec<_>>().join("\n\n")) + "\n"
}
pub fn xml(pages: &[Layout], title: &str) -> String {
    let block = |b: &Block| match b {
        Block::Para(p) => { let t = esc(trim(&text_of(&p.spans))); Some(if p.level > 0 { format!("    <baslik duzey=\"{}\">{t}</baslik>", p.level) } else { format!("    <paragraf>{t}</paragraf>") }) }
        Block::Table(t) => Some(format!("    <tablo>\n{}\n    </tablo>", joined(&t.rows, "\n", |r| format!("      <satir>{}</satir>", joined(r, "", |c| format!("<hucre>{}</hucre>", esc(c))))))),
        Block::Image(_) => None
    };
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<belge ad=\"{}\">\n{}\n</belge>\n", esc(title), pages.iter().enumerate().map(|(i, p)| format!("  <sayfa no=\"{}\">\n{}\n  </sayfa>", i + 1, p.blocks.iter().filter_map(block).collect::<Vec<_>>().join("\n"))).collect::<Vec<_>>().join("\n"))
}

/// Çok sayfalı, sıkıştırılmış RGB TIFF.
pub fn tiff(pages: &[Bitmap], dpi: f64) -> Vec<u8> {
    let mut out = vec![0x49, 0x49, 0x2a, 0, 0, 0, 0, 0];
    let mut link = 4;
    for p in pages {
        let rgb: Vec<u8> = p.data.chunks_exact(4).flat_map(|c| &c[..3]).copied().collect();
        let mut z = flate2::write::ZlibEncoder::new(vec![], flate2::Compression::default());
        let _ = z.write_all(&rgb);
        let mut z = z.finish().unwrap_or_default();
        if z.len() % 2 == 1 { z.push(0) }
        let start = out.len() as u32;
        let ex = start + z.len() as u32;
        let size = z.len() as u32;
        out.extend(z);
        for v in [8u16; 3] { out.extend(v.to_le_bytes()) }
        for v in [dpi as u32, 1, 0, 0] { out.extend(v.to_le_bytes()) }
        let at = out.len() as u32;
        out[link..link + 4].copy_from_slice(&at.to_le_bytes());
        let (w, h) = (p.width as u32, p.height as u32);
        let tags: [(u16, u16, u32, u32); 12] = [(256, 4, 1, w), (257, 4, 1, h), (258, 3, 3, ex), (259, 3, 1, 8), (262, 3, 1, 2), (273, 4, 1, start), (277, 3, 1, 3), (278, 4, 1, h), (279, 4, 1, size), (282, 5, 1, ex + 6), (283, 5, 1, ex + 6), (296, 3, 1, 2)];
        out.extend((tags.len() as u16).to_le_bytes());
        for (tag, kind, n, v) in tags { out.extend(tag.to_le_bytes()); out.extend(kind.to_le_bytes()); out.extend(n.to_le_bytes()); out.extend(v.to_le_bytes()) }
        link = out.len();
        out.extend([0; 4]);
    }
    out
}
struct Sheet { w: f64, h: f64, pw: i32, ph: i32, jpg: Vec<u8> }
/// Sayfa görüntülerinden PostScript; tek sayfa EPS olarak da geçerlidir.
fn postscript(pages: &[Sheet], eps: bool) -> Vec<u8> {
    let a85 = |b: &[u8]| {
        let mut s = String::with_capacity(b.len() * 5 / 4 + 9);
        let mut n = 0;
        let mut put = |c: char| { if n == 100 { s.push('\n'); n = 0 } s.push(c); n += 1 };
        for c in b.chunks(4) {
            let mut q = [0u8; 4];
            q[..c.len()].copy_from_slice(c);
            let mut v = u32::from_be_bytes(q);
            if v == 0 && c.len() == 4 { put('z'); continue }
            let mut g = [0u8; 5];
            for k in (0..5).rev() { g[k] = 33 + (v % 85) as u8; v /= 85 }
            for x in &g[..c.len() + 1] { put(*x as char) }
        }
        if n == 100 { s.push('\n') }
        s + "~>"
    };
    let mut o = format!("%!PS-Adobe-3.0{}\n%%BoundingBox: 0 0 {} {}\n%%LanguageLevel: 2\n%%Pages: {}\n%%EndComments\n", if eps { " EPSF-3.0" } else { "" }, pages[0].w.ceil(), pages[0].h.ceil(), pages.len());
    for (i, p) in pages.iter().enumerate() {
        let (w, h, pw, ph) = (js(p.w), js(p.h), p.pw, p.ph);
        let _ = write!(o, "%%Page: {0} {0}\n{1}gsave\n{w} {h} scale\n/DeviceRGB setcolorspace\n<< /ImageType 1 /Width {pw} /Height {ph} /BitsPerComponent 8 /Decode [0 1 0 1 0 1] /ImageMatrix [{pw} 0 0 -{ph} 0 {ph}]\n/DataSource currentfile /ASCII85Decode filter /DCTDecode filter >> image\n{2}\ngrestore\nshowpage\n", i + 1, if eps { String::new() } else { format!("<< /PageSize [{w} {h}] >> setpagedevice\n") }, a85(&p.jpg));
    }
    (o + "%%EOF\n").into_bytes()
}

pub fn jpg(b: Bitmap, q: u32) -> Vec<u8> { resim::jpeg(&Resim { w: b.width as usize, h: b.height as usize, data: b.data }, q) }
/// Yazılar slaytta ayrı kutulara konur; arka planda bir daha görünmesinler diye çizimden çıkarılır.
fn without_text(d: &Belge, page: usize) -> R<Bitmap> {
    fn hide(d: &Belge, list: Vec<H>, depth: usize) {
        for o in list { match d.kind(o) { TEXT => unsafe { (d.m.FPDFPageObj_SetIsActive)(o, 0); }, FORM if depth < 5 => hide(d, unsafe { (0..(d.m.FPDFFormObj_CountObjects)(o)).map(|k| (d.m.FPDFFormObj_GetObject)(o, k as c_ulong)).collect() }, depth + 1), _ => {} } }
    }
    d.render_with(page, 2.0, View::default(), |p| hide(d, d.objects(p), 0))
}
pub fn export_text(env: &Env, d: &Belge, pages: &[usize], format: &str, title: &str, comma: bool) -> R<Vec<u8>> {
    let step = |i: usize, p: usize| env.progress(&format!("{}. sayfa okunuyor", p + 1), 90.0 * i as f64 / pages.len() as f64);
    if format == "docx" {
        let raw = pages.iter().enumerate().map(|(i, p)| { step(i, *p); crate::akis::read_page(d, *p) }).collect::<R<Vec<_>>>()?;
        env.progress("Dosya yazılıyor", 92.0);
        return Ok(crate::word::docx(crate::akis::to_sheets(raw)))
    }
    let bare = ["txt", "xlsx", "csv", "md", "xml"].contains(&format);
    let list = pages.iter().enumerate().map(|(i, p)| { step(i, *p); layout(d, *p, !bare && format != "pptx") }).collect::<R<Vec<_>>>()?;
    if bare && list.iter().all(|l| l.blocks.is_empty()) { return fail("Bu sayfalarda yazı yok. Belge taranmışsa önce “Yazıları tanı (OCR)” aracını kullan.") }
    env.progress("Dosya yazılıyor", 92.0);
    let marked = |s: String| format!("\u{feff}{s}").into_bytes();
    Ok(match format {
        "xlsx" => xlsx(&list, comma), "html" => html(&list, title).into_bytes(), "rtf" => rtf(&list).into_bytes(), "txt" => marked(plain_text(&list)), "csv" => marked(csv(&list, comma)), "md" => markdown(&list).into_bytes(), "xml" => xml(&list, title).into_bytes(),
        "pptx" => { let backs = pages.iter().map(|p| Ok(jpg(without_text(d, *p)?, 82))).collect::<R<Vec<_>>>()?; pptx(&list, backs) }
        _ => return fail("Bilinmeyen biçim.")
    })
}
pub fn export_images(env: &Env, d: &Belge, pages: &[usize], format: &str, dpi: f64, base: &str) -> R<Vec<OutFile>> {
    let digits = d.page_count().to_string().len();
    let draw = |i: usize, p: usize| { env.page(p, i, pages.len()); d.render(p, dpi / 72.0, View { printing: true, ..Default::default() }) };
    let each = |f: &dyn Fn(usize, usize) -> R<Vec<u8>>| pages.iter().enumerate().map(|(i, p)| Ok(OutFile { name: format!("{base}-{:0digits$}.{format}", p + 1), bytes: Bytes(f(i, *p)?) })).collect::<R<Vec<_>>>();
    let sheet = |i: usize, p: usize| -> R<Sheet> { let b = draw(i, p)?; let (w, h) = d.with_page(p, |x| Ok(d.size_of(x)))?; Ok(Sheet { w, h, pw: b.width, ph: b.height, jpg: jpg(b, 90) }) };
    let one = |ext: &str, bytes: Vec<u8>| Ok(vec![OutFile { name: format!("{base}.{ext}"), bytes: Bytes(bytes) }]);
    match format {
        "tiff" => one("tif", tiff(&pages.iter().enumerate().map(|(i, p)| draw(i, *p)).collect::<R<Vec<_>>>()?, dpi)),
        "ps" => one("ps", postscript(&pages.iter().enumerate().map(|(i, p)| sheet(i, *p)).collect::<R<Vec<_>>>()?, false)),
        "eps" => each(&|i, p| Ok(postscript(&[sheet(i, p)?], true))),
        "jpg" => each(&|i, p| Ok(jpg(draw(i, p)?, 90))),
        _ => each(&|i, p| { let b = draw(i, p)?; Ok(png(b.width as usize, b.height as usize, &b.data)) })
    }
}
