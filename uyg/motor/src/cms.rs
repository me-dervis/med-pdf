//! CMS imzası: okuma, denetim ve kurma.
use crate::ag_istek::fetch;
use crate::der::{NUL, Oge, first, int, normal, octets, oid, seq, set_of, slim, time, tlv, uint};
use crate::p12::Imzaci;
use crate::sertifika::{Anahtar, Hata, Ozet, R, S, Sert, chain, ic, say, sha256};
use std::sync::Arc;

pub const TIMESTAMP: &str = "1.2.840.113549.1.9.16.2.14";
pub const SIGNING_TIME: &str = "1.2.840.113549.1.9.5";
const DIGEST: &str = "1.2.840.113549.1.9.4";
const PSS: &str = "1.2.840.113549.1.1.10";

/// Öznitelikler: numara ve ilk değerin özgün baytları.
type Nitelik = Vec<(String, Vec<u8>)>;
#[derive(Clone)]
pub struct Cms { pub cert: S, pub pool: Vec<S>, hash: Ozet, alg: String, pub signature: Vec<u8>, attrs: Option<Vec<u8>>, signed: Nitelik, unsigned: Nitelik, pub content: Option<Vec<u8>> }
fn attributes(o: &Oge) -> Option<Nitelik> { o.kids()?.iter().map(|a| { let k = a.kids()?; Some((k.first()?.oid()?, k.get(1)?.inner().map_or(vec![], |v| v.raw.to_vec()))) }).collect() }
fn find<'a>(l: &'a Nitelik, id: &str) -> Option<&'a [u8]> { l.iter().find(|a| a.0 == id).map(|a| &a.1[..]) }

pub fn parse(b: &[u8]) -> R<Cms> {
    let b = normal(b).ok_or_else(|| ic("Eksik DER verisi"))?;
    read(&b)?.ok_or_else(|| ic("İmza yapısı bozuk"))
}
fn read(b: &[u8]) -> R<Option<Cms>> {
    let Some((data, info)) = (|| {
        let data = first(b)?.kids()?.get(1)?.is(0xa0)?.inner()?.kids()?;
        let info = data.last()?.is(0x31)?.inner()?.kids()?;
        Some((data, info))
    })() else { return Ok(None) };
    let Some((sid, alg)) = info.get(1).zip(info.get(2).and_then(|o| o.inner()?.oid())) else { return Ok(None) };
    let Some(hash) = Ozet::of(&alg) else { return Err(ic("Desteklenmeyen imza türü")) };
    let pool: Vec<S> = data.iter().find(|o| o.tag == 0xa0).and_then(|o| o.kids()).unwrap_or_default().iter().filter_map(|o| Sert::read(o.raw)).map(Arc::new).collect();
    let own = if sid.tag == 0x30 { sid.kids().and_then(|k| { let (i, s) = (k.first()?.raw, k.get(1)?.body); pool.iter().find(|c| c.issued(i, s)) }) } else { pool.iter().find(|c| c.key_id() == Some(sid.body)) };
    let Some(cert) = own.cloned() else { return Err(ic("İmza sertifikası dosyada yok")) };
    Ok((|| {
        let mut rest = info[3..].iter().peekable();
        let signed = rest.next_if(|o| o.tag == 0xa0);
        let alg = rest.next()?.inner()?.oid()?;
        let signature = rest.next()?.is(4)?.body.to_vec();
        let unsigned = rest.next().filter(|o| o.tag == 0xa1);
        let content = data.get(2)?.kids()?.get(1).and_then(|o| o.inner()).map(|o| o.body.to_vec());
        // İmza, özniteliklerin SET olarak yazılmış hali üstüne atılır.
        let attrs = signed.map(|o| { let mut r = o.raw.to_vec(); r[0] = 0x31; r });
        Some(Cms { cert, pool, hash, alg, signature, attrs, signed: match signed { Some(o) => attributes(o)?, None => vec![] }, unsigned: match unsigned { Some(o) => attributes(o)?, None => vec![] }, content })
    })())
}
#[derive(PartialEq, Debug)]
pub enum Saglam { Ok, Content, Signature }
impl Cms {
    /// İçeriğin özetini ve imzanın kendisini denetler.
    pub fn intact(&self, content: impl Fn(Ozet) -> Vec<u8>) -> Saglam {
        // PAdES her zaman imzalı öznitelik ister; özniteliksiz biçim desteklenmiyor.
        let (Some(attrs), Some(key)) = (&self.attrs, &self.cert.key) else { return Saglam::Signature };
        if find(&self.signed, DIGEST).and_then(|v| Some(first(v)?.body)) != Some(&content(self.hash)) { return Saglam::Content }
        let ok = if self.alg == PSS { key.verify_pss(self.hash, attrs, &self.signature) } else { key.verify(self.hash, &[attrs], &self.signature) };
        if ok { Saglam::Ok } else { Saglam::Signature }
    }
    /// SHA-1 ile atılmış; aynı özeti veren ikinci bir belge üretilebilir.
    pub fn weak(&self) -> bool { self.hash == Ozet::Sha1 }
    pub fn token(&self) -> Option<&[u8]> { find(&self.unsigned, TIMESTAMP).filter(|t| !t.is_empty()) }
    pub fn signing_time(&self) -> Option<i64> { time(&first(find(&self.signed, SIGNING_TIME)?)?) }
    pub fn signed_attribute(&self, id: &str) -> Option<&[u8]> { find(&self.signed, id) }
}

pub struct Damga { pub time: i64, pub nonce: Option<Vec<u8>>, alg: Ozet, pub hash: Vec<u8> }
impl Damga {
    pub fn read(c: &Cms) -> R<Damga> {
        (|| {
            let f = first(c.content.as_ref()?)?.kids()?;
            let m = f.get(2)?.kids()?;
            Some(Damga { time: time(f.get(4)?)?, nonce: f[5..].iter().find(|o| o.tag == 2).map(|o| slim(o.body).to_vec()), alg: Ozet::of(&m.first()?.inner()?.oid()?)?, hash: m.get(1)?.is(4)?.body.to_vec() })
        })().ok_or_else(|| ic("Boş zaman damgası"))
    }
    /// Damga bu veriye mi ait?
    pub fn of(&self, parts: &[&[u8]]) -> bool { self.alg.hash(parts) == self.hash }
}
/// Zaman damgasının sağlam ve tam olarak bu imzaya ait olduğunu doğrular.
pub fn check_timestamp(token: &[u8], signature: &[u8]) -> R<(Cms, Damga)> {
    let c = parse(token)?;
    let d = Damga::read(&c)?;
    if !d.of(&[signature]) { return Err(ic("Zaman damgası başka bir imzaya ait")) }
    if c.intact(|h| h.hash(&[c.content.as_deref().unwrap_or(&[])])) != Saglam::Ok { return Err(ic("Zaman damgası bozuk")) }
    Ok((c, d))
}

fn algorithm() -> Vec<u8> { seq(&[&oid("2.16.840.1.101.3.4.2.1"), NUL]) }
/// PAdES B-B, zaman damgası adresi verilirse B-T düzeyinde ayrık CMS imzası.
pub fn build(digest: &[u8], key: &Imzaci, tsa: &str) -> R<Vec<u8>> {
    let rsa = match &key.cert.key { Some(Anahtar::Rsa(_)) => true, Some(_) => false, None => return say("Bu sertifikanın anahtar türü desteklenmiyor.") };
    let attr = |id: &str, v: &[u8]| seq(&[&oid(id), &tlv(0x31, &[v])]);
    let attrs = set_of(&[
        &attr("1.2.840.113549.1.9.3", &oid("1.2.840.113549.1.7.1")),
        &attr(DIGEST, &octets(digest)),
        // signingCertificateV2: imzayı tam olarak bu sertifikaya bağlar.
        &attr("1.2.840.113549.1.9.16.2.47", &seq(&[&seq(&[&seq(&[&octets(&key.cert.print())])])]))
    ]);
    let signature = (key.sign)(&attrs)?;
    let mut held = attrs.clone();
    held[0] = 0xa0;
    let mut signer = vec![
        int(1), seq(&[&key.cert.issuer, &tlv(2, &[&key.cert.serial])]), algorithm(), held,
        if rsa { seq(&[&oid(crate::sertifika::RSA), NUL]) } else { seq(&[&oid("1.2.840.10045.4.3.2")]) }, octets(&signature)
    ];
    if !tsa.is_empty() { signer.push(tlv(0xa1, &[&attr(TIMESTAMP, &timestamp(&signature, tsa)?)])) }
    let certs = chain(&key.cert, &key.pool);
    let certs: Vec<&[u8]> = certs.iter().map(|c| &c.raw[..]).collect();
    let signer: Vec<&[u8]> = signer.iter().map(|x| &x[..]).collect();
    Ok(seq(&[&oid("1.2.840.113549.1.7.2"), &tlv(0xa0, &[&seq(&[&int(1), &set_of(&[&algorithm()]), &seq(&[&oid("1.2.840.113549.1.7.1")]), &tlv(0xa0, &certs), &set_of(&[&seq(&signer)])])])]))
}
/// RFC 3161. Sunucuya yalnızca imzanın özeti gider, belge gitmez.
fn timestamp(signature: &[u8], url: &str) -> R<Vec<u8>> {
    let low = url.to_ascii_lowercase();
    if !low.starts_with("http://") && !low.starts_with("https://") { return say("Zaman damgası adresi http:// ya da https:// ile başlamalı.") }
    let mut nonce = [0; 8];
    getrandom::fill(&mut nonce).map_err(|_| ic("rastgele sayı"))?;
    nonce[0] = nonce[0] & 0x7f | 0x40;
    let body = seq(&[&int(1), &seq(&[&algorithm(), &octets(&sha256(signature))]), &uint(&nonce), &[1, 1, 0xff]]);
    let Some(reply) = fetch(url, 1 << 20, 20, Some(("application/timestamp-query", &body))) else { return say("Zaman damgası sunucusuna ulaşılamadı. Adresi denetle ya da zaman damgası olmadan imzala.") };
    let bad = || Hata::Say("Zaman damgası sunucusu geçerli bir yanıt vermedi.".into());
    let reply = normal(&reply).ok_or_else(bad)?;
    let token = (|| { let k = first(&reply)?.kids()?; if *k.first()?.inner()?.is(2)?.body.last()? > 1 { return None } Some(k.get(1)?.raw.to_vec()) })().ok_or_else(bad)?;
    match check_timestamp(&token, signature) { Ok((_, d)) if d.nonce.as_deref() == Some(&nonce) => Ok(token), _ => Err(bad()) }
}
