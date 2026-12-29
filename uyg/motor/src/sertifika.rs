//! X.509 sertifikaları: okuma, zincir kurma ve imza denetimi.
use crate::der::{Oge, first, kids, octets, oid, seq, slim, time, NUL};
use base64::Engine;
use rsa::{BoxedUint, Pkcs1v15Sign, Pss, PublicKey};
use serde::Serialize;
use sha2::Digest;
use std::sync::Arc;

/// `Say` kullanıcıya gösterilir; `Ic` yalnızca günlüğe yazılır.
#[derive(Debug)]
pub enum Hata { Say(String), Ic(String) }
pub type R<T> = Result<T, Hata>;
pub fn say<T>(m: impl Into<String>) -> R<T> { Err(Hata::Say(m.into())) }
pub fn ic(m: &str) -> Hata { Hata::Ic(m.into()) }
pub fn now() -> i64 {
    #[cfg(feature = "sinama")]
    if let t @ 1.. = CLOCK.load(std::sync::atomic::Ordering::Relaxed) { return t }
    chrono::Utc::now().timestamp_millis()
}
/// Testler başka bir anda çalışıyormuş gibi davranabilir.
#[cfg(feature = "sinama")]
pub static CLOCK: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Ozet { Sha1, Sha256, Sha384, Sha512 }
impl Ozet {
    const ALL: [(Ozet, &'static str); 4] = [(Ozet::Sha1, "1.3.14.3.2.26"), (Ozet::Sha256, "2.16.840.1.101.3.4.2.1"), (Ozet::Sha384, "2.16.840.1.101.3.4.2.2"), (Ozet::Sha512, "2.16.840.1.101.3.4.2.3")];
    pub fn of(id: &str) -> Option<Ozet> { Self::ALL.iter().find(|x| x.1 == id).map(|x| x.0) }
    fn id(self) -> &'static str { Self::ALL.iter().find(|x| x.0 == self).unwrap().1 }
    pub fn hash(self, parts: &[&[u8]]) -> Vec<u8> {
        fn go<D: Digest>(p: &[&[u8]]) -> Vec<u8> { let mut d = D::new(); for x in p { d.update(x) } d.finalize().to_vec() }
        match self { Ozet::Sha1 => go::<sha1::Sha1>(parts), Ozet::Sha256 => go::<sha2::Sha256>(parts), Ozet::Sha384 => go::<sha2::Sha384>(parts), Ozet::Sha512 => go::<sha2::Sha512>(parts) }
    }
}
pub fn sha256(b: &[u8]) -> Vec<u8> { Ozet::Sha256.hash(&[b]) }
/// PKCS#1 v1.5 imzasının içindeki özet kaydı.
pub fn digest_info(h: Ozet, digest: &[u8]) -> Vec<u8> { seq(&[&seq(&[&oid(h.id()), NUL]), &octets(digest)]) }

pub enum Anahtar { Rsa(Box<PublicKey>), P256(Box<p256::ecdsa::VerifyingKey>), P384(Box<p384::ecdsa::VerifyingKey>), P521(Box<p521::ecdsa::VerifyingKey>) }
pub const RSA: &str = "1.2.840.113549.1.1.1";
pub const EC: &str = "1.2.840.10045.2.1";
impl Anahtar {
    /// SubjectPublicKeyInfo
    fn read(spki: &Oge) -> Option<Anahtar> {
        let [alg, key] = spki.kids()?[..] else { return None };
        let (alg, key) = (alg.kids()?, key.bits()?);
        match alg.first()?.oid()?.as_str() {
            RSA => {
                let [n, e] = first(key)?.kids()?[..] else { return None };
                let big = |o: Oge| { let b = slim(o.is(2)?.body); BoxedUint::from_be_slice(b, b.len() as u32 * 8).ok() };
                Some(Anahtar::Rsa(Box::new(PublicKey::new_with_size_limits(big(n)?, big(e)?, 512..=16384).ok()?)))
            }
            EC => match alg.get(1)?.oid()?.as_str() {
                "1.2.840.10045.3.1.7" => Some(Anahtar::P256(Box::new(p256::ecdsa::VerifyingKey::from_sec1_bytes(key).ok()?))),
                "1.3.132.0.34" => Some(Anahtar::P384(Box::new(p384::ecdsa::VerifyingKey::from_sec1_bytes(key).ok()?))),
                "1.3.132.0.35" => Some(Anahtar::P521(Box::new(p521::ecdsa::VerifyingKey::from_sec1_bytes(key).ok()?))),
                _ => None
            },
            _ => None
        }
    }
    pub fn is_rsa(&self) -> bool { matches!(self, Anahtar::Rsa(_)) }
    pub fn verify(&self, h: Ozet, parts: &[&[u8]], sig: &[u8]) -> bool {
        use p256::ecdsa::signature::hazmat::PrehashVerifier;
        let d = h.hash(parts);
        match self {
            Anahtar::Rsa(k) => { let full = digest_info(h, &d); k.verify(Pkcs1v15Sign { hash_len: None, prefix: full[..full.len() - d.len()].into() }, &d, sig).is_ok() }
            Anahtar::P256(k) => p256::ecdsa::Signature::from_der(sig).is_ok_and(|s| k.verify_prehash(&d, &s).is_ok()),
            Anahtar::P384(k) => p384::ecdsa::Signature::from_der(sig).is_ok_and(|s| k.verify_prehash(&d, &s).is_ok()),
            Anahtar::P521(k) => p521::ecdsa::Signature::from_der(sig).is_ok_and(|s| k.verify_prehash(&d, &s).is_ok())
        }
    }
    /// RSA-PSS; tuz uzunluğu imzadan bulunur.
    pub fn verify_pss(&self, h: Ozet, data: &[u8], sig: &[u8]) -> bool {
        let Anahtar::Rsa(k) = self else { return false };
        let d = h.hash(&[data]);
        match h {
            Ozet::Sha1 => k.verify(Pss { blinded: false, digest: sha1::Sha1::new(), salt_len: None }, &d, sig),
            Ozet::Sha256 => k.verify(Pss { blinded: false, digest: sha2::Sha256::new(), salt_len: None }, &d, sig),
            Ozet::Sha384 => k.verify(Pss { blinded: false, digest: sha2::Sha384::new(), salt_len: None }, &d, sig),
            Ozet::Sha512 => k.verify(Pss { blinded: false, digest: sha2::Sha512::new(), salt_len: None }, &d, sig)
        }.is_ok()
    }
}

pub struct Uzanti { pub id: String, pub critical: bool, pub value: Vec<u8> }
pub struct Sert {
    pub raw: Vec<u8>, tbs: Vec<u8>, alg: String, sig: Vec<u8>,
    pub serial: Vec<u8>, pub issuer: Vec<u8>, pub subject: Vec<u8>, pub from: i64, pub to: i64,
    /// Açık anahtarın yalın bitleri ve bütün kaydı.
    pub key_bits: Vec<u8>, pub spki: Vec<u8>, pub key: Option<Anahtar>, pub exts: Vec<Uzanti>,
    issuer_id: String, subject_id: String
}
pub type S = Arc<Sert>;

fn string(o: &Oge) -> String {
    match o.tag {
        0x1e => String::from_utf16_lossy(&o.body.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        0x14 => o.body.iter().map(|b| *b as char).collect(),
        _ => String::from_utf8_lossy(o.body).into_owned()
    }
}
/// Adın alanları: numara ve değer.
fn fields(name: &[u8]) -> Option<Vec<(String, String)>> {
    let mut out = vec![];
    for rdn in first(name)?.kids()? { for a in rdn.kids()? { let [k, v] = a.kids()?[..] else { return None }; out.push((k.oid()?, string(&v))) } }
    Some(out)
}
fn canonical(name: &[u8]) -> Option<String> { Some(fields(name)?.into_iter().map(|(k, v)| format!("{k}={}\n", v.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase())).collect()) }
pub fn common_name(name: &[u8]) -> String {
    let f = fields(name).unwrap_or_default();
    ["2.5.4.3", "2.5.4.10"].iter().find_map(|k| f.iter().find(|x| x.0 == *k && !x.1.is_empty())).map_or("Adsız sertifika".into(), |x| x.1.clone())
}

impl Sert {
    pub fn read(der: &[u8]) -> Option<Sert> {
        let whole = first(der)?.is(0x30)?;
        let [tbs, alg, sig] = whole.kids()?[..] else { return None };
        let f = tbs.is(0x30)?.kids()?;
        let i = usize::from(f.first()?.tag == 0xa0);
        let at = |k: usize| f.get(i + k).copied();
        let dates = at(3)?.kids()?;
        let mut exts = vec![];
        for x in f.iter().filter(|x| x.tag == 0xa3) { for e in x.inner()?.kids()? {
            let p = e.kids()?;
            exts.push(Uzanti { id: p.first()?.oid()?, critical: p.get(1)?.tag == 1 && p.get(1)?.body != [0], value: p.last()?.is(4)?.body.to_vec() });
        } }
        let (issuer, subject, spki) = (at(2)?.raw, at(4)?.raw, at(5)?);
        Some(Sert {
            raw: whole.raw.to_vec(), tbs: tbs.raw.to_vec(), alg: alg.kids()?.first()?.oid()?, sig: sig.bits()?.to_vec(),
            serial: at(0)?.is(2)?.body.to_vec(), issuer: issuer.to_vec(), subject: subject.to_vec(), from: time(dates.first()?)?, to: time(dates.get(1)?)?,
            key_bits: spki.kids()?.get(1)?.bits()?.to_vec(), spki: spki.raw.to_vec(), key: Anahtar::read(&spki), exts,
            issuer_id: canonical(issuer)?, subject_id: canonical(subject)?
        })
    }
    /// PEM ya da DER.
    pub fn open(b: &[u8]) -> Option<Sert> { Sert::read(&from_pem(b)) }
    pub fn ext(&self, id: &str) -> Option<&[u8]> { self.exts.iter().find(|e| e.id == id).map(|e| &e.value[..]) }
    /// Anahtarın kullanılabileceği işler; ilk bit imzadır. Yazmıyorsa hepsi.
    fn usage(&self) -> u8 { self.ext("2.5.29.15").map_or(0xff, |v| first(v).and_then(|o| o.bits().and_then(|b| b.first().copied())).unwrap_or(0)) }
    pub fn can_sign(&self) -> bool { self.usage() & 0xc0 != 0 }
    pub fn ca(&self) -> bool { self.usage() & 4 != 0 && self.ext("2.5.29.19").is_some_and(|v| first(v).and_then(|o| o.inner()).is_some_and(|o| o.tag == 1 && o.body != [0])) }
    pub fn extended(&self, id: &str) -> bool { self.ext("2.5.29.37").and_then(|v| first(v)?.kids()).is_some_and(|l| l.iter().any(|o| o.oid().as_deref() == Some(id))) }
    /// Belge imzalayabilir mi? Yalnızca web sunucuları için verilmiş sertifika, kökü tanınsa da kişiyi kanıtlamaz.
    pub fn for_documents(&self) -> bool {
        let uses: Vec<String> = self.ext("2.5.29.37").and_then(|v| first(v)?.kids()).unwrap_or_default().iter().filter_map(|o| o.oid()).collect();
        let web = |id: &str| id == "1.3.6.1.5.5.7.3.1" || id == "1.3.6.1.5.5.7.3.2";
        self.can_sign() && !(self.extended("1.3.6.1.5.5.7.3.1") && uses.iter().all(|u| web(u)))
    }
    pub fn key_id(&self) -> Option<&[u8]> { self.ext("2.5.29.14").and_then(|v| Some(first(v)?.is(4)?.body)) }
    pub fn name(&self) -> String { common_name(&self.subject) }
    pub fn issuer_name(&self) -> String { common_name(&self.issuer) }
    pub fn issued(&self, issuer: &[u8], serial: &[u8]) -> bool { slim(&self.serial) == slim(serial) && (self.issuer == issuer || canonical(issuer).is_some_and(|c| c == self.issuer_id)) }
    /// Ad ve anahtar kimliğine göre bu sertifikayı `up` mı verdi? İmza ayrıca denetlenir.
    pub fn issued_by(&self, up: &Sert) -> bool {
        if self.issuer_id != up.subject_id || up.usage() & 4 == 0 { return false }
        let Some(aki) = self.ext("2.5.29.35").and_then(first) else { return true };
        kids(aki.body).flatten().all(|o| match o.tag { 0x80 => up.key_id().is_none_or(|k| k == o.body), 0x82 => slim(o.body) == slim(&up.serial), _ => true })
    }
    pub fn self_signed(&self) -> bool { self.issued_by(self) }
    pub fn signed_by(&self, up: &Sert) -> bool { up.signed(&self.alg, &self.tbs, &self.sig) }
    /// Bu sertifikanın anahtarıyla, `alg` türünde atılmış imza.
    pub fn signed(&self, alg: &str, data: &[u8], sig: &[u8]) -> bool {
        let (h, rsa) = match alg {
            "1.2.840.113549.1.1.5" => (Ozet::Sha1, true), "1.2.840.113549.1.1.11" => (Ozet::Sha256, true), "1.2.840.113549.1.1.12" => (Ozet::Sha384, true), "1.2.840.113549.1.1.13" => (Ozet::Sha512, true),
            "1.2.840.10045.4.1" => (Ozet::Sha1, false), "1.2.840.10045.4.3.2" => (Ozet::Sha256, false), "1.2.840.10045.4.3.3" => (Ozet::Sha384, false), "1.2.840.10045.4.3.4" => (Ozet::Sha512, false),
            _ => return false
        };
        self.key.as_ref().is_some_and(|k| k.is_rsa() == rsa && k.verify(h, &[data], sig))
    }
    pub fn print(&self) -> Vec<u8> { sha256(&self.raw) }
}
/// Metin (PEM) olarak yazılmışsa içindeki ilk DER.
pub fn from_pem(b: &[u8]) -> Vec<u8> {
    let start = b.windows(11).take(200).position(|w| w == b"-----BEGIN ");
    let der = start.and_then(|_| { let t = String::from_utf8_lossy(b); let t = t.split_once("-----BEGIN ")?.1.split_once("-----")?.1; let t: String = t.split_once("-----END")?.0.split_whitespace().collect(); base64::engine::general_purpose::STANDARD.decode(t).ok() });
    der.unwrap_or_else(|| b.to_vec())
}
pub fn read_all<'a>(l: impl IntoIterator<Item = &'a Vec<u8>>) -> Vec<S> { l.into_iter().filter_map(|d| Sert::read(d)).map(Arc::new).collect() }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertInfo { pub name: String, pub issuer: String, pub valid_to: i64, pub qualified: bool, pub problem: Option<&'static str> }
pub fn info(x: &Sert) -> CertInfo {
    let now = now();
    CertInfo {
        name: x.name(), issuer: x.issuer_name(), valid_to: x.to,
        qualified: x.ext("1.3.6.1.5.5.7.1.3").and_then(|v| first(v)?.kids()).is_some_and(|l| l.iter().any(|q| q.inner().and_then(|o| o.oid()).as_deref() == Some("0.4.0.1862.1.1"))),
        problem: if x.ca() { Some("Bu bir kuruluş sertifikası; imza için kişisel sertifika gerekir.") } else if !x.can_sign() { Some("Bu sertifika imzalama için verilmemiş.") }
            else if now > x.to { Some("Sertifikanın süresi dolmuş.") } else if now < x.from { Some("Sertifika henüz geçerli değil.") } else { None }
    }
}
/// İmza sertifikasından köke doğru, eldeki sertifikalarla kurulabilen zincir.
pub fn chain<'a>(leaf: &S, pool: impl IntoIterator<Item = &'a S> + Clone) -> Vec<S> {
    let mut out = vec![leaf.clone()];
    while out.len() < 8 {
        let c = out[out.len() - 1].clone();
        if c.self_signed() { break }
        let Some(up) = pool.clone().into_iter().find(|p| p.ca() && c.issued_by(p) && c.signed_by(p)) else { break };
        if out.iter().any(|x| x.raw == up.raw) { break }
        out.push(up.clone());
    }
    out
}
