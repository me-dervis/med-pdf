//! Süreçte açık olan belge ve ona gelen istekler.
use crate::belge::{Belge, DocInfo, Kind, PdfError, R, View, fail};
use crate::pdfium::Api;
use crate::tel::{Bytes, Edit};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

/// Açılan nesneler (sayfa görüntüleri) bu kadar yer tutunca belge kapatılıp yeniden açılır.
pub const LIMIT: usize = 256 << 20;
/// PDFium artımlı kayda yalnızca değişeni değil, açılmış bütün nesneleri yazar; bu yüzden çok gezilmiş belge, değişiklikten önce yenilenir.
const BEFORE_EDIT: usize = 8 << 20;
const SEAM: usize = 1024;
/// Değişikliğin sonucu. Artımlı kayıtta büyük dosya süreçler arasında dolaşmasın diye yalnızca `base` baytından sonrası gelir; `seam`, öncesinin son baytlarıdır.
#[derive(Serialize)]
#[serde(untagged)]
pub enum Applied { Whole { info: DocInfo, bytes: Bytes }, Tail { info: DocInfo, base: usize, seam: Bytes, tail: Bytes } }
#[derive(Serialize)]
struct Shot { width: i32, height: i32, packed: bool, data: Bytes }
pub struct Oturum {
    m: &'static Api, limit: usize, doc: Option<Belge>,
    /// Ana süreçteki sürüm, belgenin açıldığı baytlar ile bu ektir.
    tail: Vec<u8>,
    /// Belge, ana süreçte olmayan bir ara kayıttan açıldı.
    apart: bool,
    /// Belgede henüz kaydı alınmamış değişiklik var.
    changed: bool
}
fn arg<T: DeserializeOwned>(a: &mut [Value], i: usize) -> R<T> { serde_json::from_value(a.get_mut(i).map_or(Value::Null, Value::take)).or_else(|e| fail(format!("Geçersiz istek: {e}"))) }
fn or<T: DeserializeOwned>(a: &mut [Value], i: usize, other: T) -> R<T> { Ok(arg::<Option<T>>(a, i)?.unwrap_or(other)) }
fn out<T: Serialize>(v: T) -> R<Value> { serde_json::to_value(v).or_else(|e| fail(e.to_string())) }
impl Oturum {
    pub fn new(m: &'static Api, limit: usize) -> Oturum { Oturum { m, limit, doc: None, tail: vec![], apart: false, changed: false } }
    fn open(&mut self, bytes: Arc<Vec<u8>>, password: &str) -> R<()> {
        let next = Belge::open(self.m, bytes, password)?;
        if next.page_count() < 1 { return Err(PdfError { code: Kind::Invalid, message: "Bu PDF hiç sayfa içermiyor.".into() }) }
        self.doc = Some(next);
        self.tail.clear();
        (self.apart, self.changed) = (false, false);
        Ok(())
    }
    fn doc(&self) -> R<&Belge> { self.doc.as_ref().map_or_else(|| fail("Belge açık değil."), Ok) }
    fn lighten(&mut self, limit: usize) -> R<()> {
        let Some(d) = self.doc.as_ref().filter(|d| d.held() > limit) else { return Ok(()) };
        let (apart, password) = (self.apart || self.changed, d.password().to_string());
        let bytes = if self.changed { d.save(d.signature_count() > 0)?.into() } else if self.tail.is_empty() { d.source().clone() } else { [&d.source()[..], &self.tail].concat().into() };
        self.open(bytes, &password)?;
        self.apart = apart;
        Ok(())
    }
    pub fn handle(&mut self, op: &str, mut args: Vec<Value>) -> R<Value> {
        let a = &mut args[..];
        match op {
            "open" => { let (b, p) = (arg::<Bytes>(a, 0)?, or(a, 1, String::new())?); return self.open(b.0.into(), &p).map(|_| Value::Null) }
            "verify" => { let (b, p) = (arg::<Bytes>(a, 0)?, or(a, 1, String::new())?); return Ok(json!(Belge::open(self.m, b.0.into(), &p)?.page_count())) }
            _ => {}
        }
        self.doc()?;
        self.lighten(self.limit)?;
        if op == "apply" { let (e, full) = (arg::<Edit>(a, 0)?, or(a, 1, false)?); return self.apply(e, full).and_then(out) }
        let d = self.doc()?;
        // JS'ten sonsuz sayı boş gelir.
        const ALL: usize = u32::MAX as usize;
        match op {
            "info" => out(d.info()),
            "render" => { let v = View { printing: or(a, 2, false)?, crisp: or(a, 3, false)?, bare: or(a, 4, false)? }; let b = d.render(arg(a, 0)?, arg(a, 1)?, v)?; let small = if or(a, 5, false)? { crate::topla::pack(&b.data) } else { None }; out(Shot { width: b.width, height: b.height, packed: small.is_some(), data: Bytes(small.unwrap_or(b.data)) }) }
            "text" => out(d.text(arg(a, 0)?)?),
            "search" => out(d.search(&arg::<String>(a, 0)?, arg(a, 1)?, or(a, 2, crate::ara::MAX_HITS)?, or(a, 3, 0)?, or(a, 4, ALL)?)),
            "attachment" => out(Bytes(d.attachment(&arg::<String>(a, 0)?)?)),
            "pageAttachments" => out(d.page_attachments(arg(a, 0)?, or(a, 1, ALL)?)),
            "save" => out(Bytes(d.save(or(a, 0, false)?)?)),
            "signatures" => out(d.signatures()),
            "marks" => out(d.marks(arg(a, 0)?)?),
            "notes" => out(d.notes(arg(a, 0)?, or(a, 1, ALL)?)?),
            "properties" => out(d.properties()),
            "links" => out(d.links(arg(a, 0)?)?),
            "webLinks" => out(d.web_links(arg(a, 0)?, or(a, 1, ALL)?)?),
            "protect" => out(Bytes(d.protect(&or(a, 0, String::new())?, &or(a, 1, String::new())?, or(a, 2, 0i64)? as u32)?)),
            "charBoxes" => out(d.char_boxes(arg(a, 0)?)?),
            "isOwner" => out(d.is_owner()),
            "reading" => out(d.reading(arg(a, 0)?)?),
            "lineAt" => out(d.line_at(arg(a, 0)?, arg(a, 1)?, arg(a, 2)?)?),
            "editPage" => out(d.edit_page(arg(a, 0)?)?),
            _ => fail(format!("Geçersiz işlem: {op}"))
        }
    }
    /// Değişikliği uygular ve yeni sürümü verir. Tek istektir: arada süreç yenilenirse yapılmamış değişiklik yapılmış sanılmaz.
    fn apply(&mut self, e: Edit, full: bool) -> R<Applied> {
        self.lighten(self.limit.min(BEFORE_EDIT))?;
        let mut meta = None;
        for x in if let Edit::Many { edits } = e { edits } else { vec![e] } {
            // İçerik değişikliğinde PDFium ortak kaynakları bulmak için bütün belgeyi açar; sınır ona göre geniş tutulur ki her sayfada baştan başlanmasın.
            self.lighten(self.limit.max((self.doc()?.source().len() * 3 / 2).min(5 * self.limit)))?;
            self.changed = true;
            self.doc()?.edit(&x)?;
            if let Edit::Meta { values } = x { meta = Some(values) }
        }
        if let Some(v) = meta { return self.describe(&v) }
        let d = self.doc()?;
        let source = d.source();
        // Belgenin çoğu açıldıysa artımlı kayıt dosyayı ikiye katlar; baştan yazılır. İmzalı belgenin özgün baytlarına dokunulmaz.
        let whole = full || d.signature_count() == 0 && (self.apart || d.held() > BEFORE_EDIT.max(source.len() / 2));
        if !whole && !self.apart && let Some(tail) = d.save_tail() {
            let r = Applied::Tail { info: d.info(), base: source.len(), seam: Bytes(source[source.len().saturating_sub(SEAM)..].to_vec()), tail: Bytes(tail.clone()) };
            self.tail = tail;
            self.changed = false;
            return Ok(r)
        }
        let (bytes, password) = (Arc::new(d.save(!whole)?), d.password().to_string());
        self.open(bytes.clone(), &password)?;
        Ok(Applied::Whole { info: self.doc()?.info(), bytes: Bytes(bytes.to_vec()) })
    }
    /// Belge bilgileri değişince XMP üst verisi de değişir. PDFium onu yazamadığı için kaydın sonuna eklenir; imzasız belge, eski değer kalmasın diye baştan yazılır.
    fn describe(&mut self, values: &BTreeMap<String, String>) -> R<Applied> {
        let d = self.doc()?;
        let (signed, password) = (d.signature_count() > 0, d.password().to_string());
        let mut bytes = d.save(signed)?;
        if let Some(b) = crate::ustveri::sync(&bytes, values) { bytes = if signed { b } else { Belge::open(self.m, b.into(), &password)?.save(false)? } }
        self.open(bytes.clone().into(), &password)?;
        Ok(Applied::Whole { info: self.doc()?.info(), bytes: Bytes(bytes) })
    }
}
