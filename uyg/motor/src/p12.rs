//! .p12 / .pfx dosyasından imza anahtarı. Eski RC2 ve 3DES korumalı dosyalar da okunur.
use crate::der::{Oge, first, normal, slim};
use crate::sertifika::{Anahtar, EC, Hata, Ozet, R, RSA, S, Sert, digest_info, ic, say, sha256};
use aes::cipher::{BlockCipherDecrypt, KeyInit};
use getrandom::SysRng;
use hmac::{Hmac, Mac};
use rsa::{BoxedUint, Pkcs1v15Sign, PrivateKey};
use std::sync::Arc;
use zeroize::Zeroizing;

/// İmza atabilen anahtar: `.p12` dosyasından ya da karttan. `sign`, SHA-256 ile imzalar; RSA için PKCS#1 v1.5, EC için DER kodlu ECDSA döner.
pub struct Imzaci<'a> { pub cert: S, pub pool: Vec<S>, pub sign: Box<dyn Fn(&[u8]) -> R<Vec<u8>> + 'a> }

type Gizli = Zeroizing<Vec<u8>>;
fn mac(h: Ozet, key: &[u8], data: &[&[u8]]) -> Vec<u8> {
    macro_rules! go { ($d:ty) => {{ let mut m = <Hmac<$d> as hmac::KeyInit>::new_from_slice(key).unwrap(); for x in data { m.update(x) } m.finalize().into_bytes().to_vec() }} }
    match h { Ozet::Sha1 => go!(sha1::Sha1), Ozet::Sha256 => go!(sha2::Sha256), Ozet::Sha384 => go!(sha2::Sha384), Ozet::Sha512 => go!(sha2::Sha512) }
}
/// RFC 7292 ek B: parola, tuz ve amaçtan anahtar türetir.
fn derive(h: Ozet, pass: &[u8], salt: &[u8], id: u8, rounds: u32, n: usize) -> Gizli {
    let (u, v) = match h { Ozet::Sha1 => (20, 64), Ozet::Sha256 => (32, 64), Ozet::Sha384 => (48, 128), Ozet::Sha512 => (64, 128) };
    let fill = |b: &[u8]| -> Vec<u8> { if b.is_empty() { vec![] } else { b.iter().copied().cycle().take(v * b.len().div_ceil(v)).collect() } };
    let mut i: Gizli = Zeroizing::new([fill(salt), fill(pass)].concat());
    let mut out: Gizli = Zeroizing::new(vec![]);
    while out.len() < n {
        let mut a = h.hash(&[&vec![id; v], &i]);
        for _ in 1..rounds { a = h.hash(&[&a]) }
        let b: Vec<u8> = a.iter().copied().cycle().take(v).collect();
        for part in i.chunks_mut(v) { let mut carry = 1u16; for (x, y) in part.iter_mut().zip(&b).rev() { carry += *x as u16 + *y as u16; *x = carry as u8; carry >>= 8 } }
        let more = u.min(n - out.len());
        out.extend(&a[..more]);
    }
    out
}
fn pbkdf2(h: Ozet, pass: &[u8], salt: &[u8], rounds: u32, n: usize) -> Gizli {
    let mut out: Gizli = Zeroizing::new(vec![]);
    let mut k = 1u32;
    while out.len() < n {
        let mut u = mac(h, pass, &[salt, &k.to_be_bytes()]);
        let mut t = u.clone();
        for _ in 1..rounds { u = mac(h, pass, &[&u]); for (x, y) in t.iter_mut().zip(&u) { *x ^= y } }
        out.extend(&t);
        k += 1;
    }
    out.truncate(n);
    out
}
/// CBC çözümü; dolgu denetlenip atılır.
fn cbc<C: BlockCipherDecrypt>(c: C, iv: &[u8], data: &[u8]) -> Option<Gizli> {
    let n = C::block_size();
    if data.is_empty() || !data.len().is_multiple_of(n) || iv.len() != n { return None }
    let mut out: Gizli = Zeroizing::new(data.to_vec());
    let mut last = iv;
    for (o, d) in out.chunks_exact_mut(n).zip(data.chunks_exact(n)) { c.decrypt_block(o.try_into().ok()?); for (x, y) in o.iter_mut().zip(last) { *x ^= y } last = d }
    let p = *out.last()? as usize;
    if p == 0 || p > n || out[out.len() - p..].iter().any(|x| *x as usize != p) { return None }
    let len = out.len() - p;
    out.truncate(len);
    Some(out)
}
const ROUNDS: u32 = 10_000_000;
fn count(o: &Oge) -> Option<u32> { let b = slim(o.is(2)?.body); if b.len() > 4 { return None } Some(b.iter().fold(0, |v, x| v << 8 | *x as u32)).filter(|n| (1..=ROUNDS).contains(n)) }
/// Parolayla korunan bölümü çözer. `None`: tanınmayan koruma ya da yanlış parola.
fn open_box(alg: &Oge, data: &[u8], pass: &str, wide: &[u8]) -> Option<Gizli> {
    let a = alg.kids()?;
    let id = a.first()?.oid()?;
    let p = a.get(1)?.kids()?;
    let des3 = |k: &[u8]| des::TdesEde3::new_from_slice(k).ok();
    if id == "1.2.840.113549.1.5.13" {
        let (kdf, enc) = (p.first()?.kids()?, p.get(1)?.kids()?);
        if kdf.first()?.oid()? != "1.2.840.113549.1.5.12" { return None }
        let k = kdf.get(1)?.kids()?;
        let h = match k.iter().find(|o| o.tag == 0x30).and_then(|o| o.inner()?.oid()).as_deref() { None | Some("1.2.840.113549.2.7") => Ozet::Sha1, Some("1.2.840.113549.2.9") => Ozet::Sha256, Some("1.2.840.113549.2.10") => Ozet::Sha384, Some("1.2.840.113549.2.11") => Ozet::Sha512, _ => return None };
        let key = |n: usize| -> Option<Gizli> { Some(pbkdf2(h, pass.as_bytes(), k.first()?.is(4)?.body, count(k.get(1)?)?, n)) };
        let iv = enc.get(1)?.body;
        return match enc.first()?.oid()?.as_str() {
            "2.16.840.1.101.3.4.1.2" => cbc(aes::Aes128::new_from_slice(&key(16)?).ok()?, iv, data),
            "2.16.840.1.101.3.4.1.22" => cbc(aes::Aes192::new_from_slice(&key(24)?).ok()?, iv, data),
            "2.16.840.1.101.3.4.1.42" => cbc(aes::Aes256::new_from_slice(&key(32)?).ok()?, iv, data),
            "1.2.840.113549.3.7" => cbc(des3(&key(24)?)?, iv, data),
            _ => None
        }
    }
    let (salt, rounds) = (p.first()?.is(4)?.body, count(p.get(1)?)?);
    let key = |n: usize| derive(Ozet::Sha1, wide, salt, 1, rounds, n);
    let iv = derive(Ozet::Sha1, wide, salt, 2, rounds, 8);
    match id.strip_prefix("1.2.840.113549.1.12.1.")? {
        "3" => cbc(des3(&key(24))?, &iv, data),
        "4" => { let k = key(16); cbc(des3(&Zeroizing::new([&k[..], &k[..8]].concat()))?, &iv, data) }
        "5" => cbc(rc2::Rc2::new_with_eff_key_len(&key(16), 128), &iv, data),
        "6" => cbc(rc2::Rc2::new_with_eff_key_len(&key(5), 40), &iv, data),
        _ => None
    }
}

enum Ozel { Rsa(Box<PrivateKey>), P256(Box<p256::ecdsa::SigningKey>), P384(Box<p384::ecdsa::SigningKey>), P521(Box<p521::ecdsa::SigningKey>) }
impl Ozel {
    /// PKCS#8
    fn read(b: &[u8]) -> Option<Ozel> {
        let p = first(b)?.kids()?;
        let alg = p.get(1)?.kids()?;
        let k = first(p.get(2)?.is(4)?.body)?.kids()?;
        match alg.first()?.oid()?.as_str() {
            RSA => {
                let big = |i: usize| { let b = slim(k.get(i)?.is(2)?.body); BoxedUint::from_be_slice(b, b.len() as u32 * 8).ok() };
                Some(Ozel::Rsa(Box::new(PrivateKey::from_components(big(1)?, big(2)?, big(3)?, vec![big(4)?, big(5)?]).ok()?)))
            }
            EC => {
                let d = k.get(1)?.is(4)?.body;
                let wide = |n: usize| -> Gizli { let d = slim(d); Zeroizing::new([vec![0; n.saturating_sub(d.len())], d.to_vec()].concat()) };
                match alg.get(1)?.oid()?.as_str() {
                    "1.2.840.10045.3.1.7" => Some(Ozel::P256(Box::new(p256::ecdsa::SigningKey::from_slice(&wide(32)).ok()?))),
                    "1.3.132.0.34" => Some(Ozel::P384(Box::new(p384::ecdsa::SigningKey::from_slice(&wide(48)).ok()?))),
                    "1.3.132.0.35" => Some(Ozel::P521(Box::new(p521::ecdsa::SigningKey::from_slice(&wide(66)).ok()?))),
                    _ => None
                }
            }
            _ => None
        }
    }
    fn sign(&self, data: &[u8]) -> Option<Vec<u8>> {
        use p256::ecdsa::signature::hazmat::RandomizedPrehashSigner;
        let d = sha256(data);
        macro_rules! ec { ($k:expr, $t:ty) => {{ let s: $t = $k.sign_prehash_with_rng(&mut SysRng, &d).ok()?; Some(s.to_der().as_bytes().to_vec()) }} }
        match self {
            Ozel::Rsa(k) => { let full = digest_info(Ozet::Sha256, &d); k.sign_with_rng(&mut SysRng, Pkcs1v15Sign { hash_len: None, prefix: full[..full.len() - d.len()].into() }, &d).ok() }
            Ozel::P256(k) => ec!(k, p256::ecdsa::Signature), Ozel::P384(k) => ec!(k, p384::ecdsa::Signature), Ozel::P521(k) => ec!(k, p521::ecdsa::Signature)
        }
    }
    /// Sertifika bu anahtarın mı? Bir deneme imzasıyla anlaşılır.
    fn fits(&self, c: &Sert) -> bool {
        let same = matches!((self, &c.key), (Ozel::Rsa(_), Some(Anahtar::Rsa(_))) | (Ozel::P256(_), Some(Anahtar::P256(_))) | (Ozel::P384(_), Some(Anahtar::P384(_))) | (Ozel::P521(_), Some(Anahtar::P521(_))));
        same && self.sign(b"MED-PDF").is_some_and(|s| c.key.as_ref().unwrap().verify(Ozet::Sha256, &[b"MED-PDF"], &s))
    }
}

pub fn open(bytes: &[u8], password: &str) -> R<Imzaci<'static>> {
    let bad = || Hata::Say("Bu sertifika dosyası okunamadı.".into());
    let not = || Hata::Say("Bu dosya geçerli bir sertifika dosyası değil.".into());
    let b = normal(bytes).ok_or_else(not)?;
    let top = first(&b).and_then(|o| o.is(0x30)?.kids()).ok_or_else(not)?;
    /// `ContentInfo` içindeki düz veri.
    fn data<'a>(o: &Oge<'a>) -> Option<&'a [u8]> { let k = o.kids()?; if k.first()?.oid()? != "1.2.840.113549.1.7.1" { return None } Some(k.get(1)?.inner()?.is(4)?.body) }
    let safe = top.get(1).and_then(data).ok_or_else(bad)?;
    let mut wide: Gizli = Zeroizing::new(password.encode_utf16().chain([0]).flat_map(u16::to_be_bytes).collect());
    if let Some(m) = top.get(2) {
        let check = |wide: &[u8]| -> Option<bool> {
            let k = m.kids()?;
            let [alg, want] = k.first()?.kids()?[..] else { return None };
            let h = Ozet::of(&alg.inner()?.oid()?)?;
            let n = k.get(2).map_or(Some(1), count)?;
            let key = derive(h, wide, k.get(1)?.is(4)?.body, 3, n, h.hash(&[]).len());
            Some(mac(h, &key, &[safe]) == want.is(4)?.body)
        };
        let mut ok = check(&wide).ok_or_else(bad)?;
        // Boş parola iki ayrı biçimde yazılabiliyor.
        if !ok && password.is_empty() && check(&[]) == Some(true) { wide = Zeroizing::new(vec![]); ok = true }
        if !ok { return say("Sertifika parolası yanlış.") }
    }
    let (mut keys, mut certs) = (vec![], vec![]);
    let boxes = normal(safe).ok_or_else(bad)?;
    for c in first(&boxes).and_then(|o| o.kids()).ok_or_else(bad)? {
        let plain: Gizli = match data(&c) {
            Some(d) => Zeroizing::new(d.to_vec()),
            None => {
                let e = (|| { let k = c.kids()?; if k.first()?.oid()? != "1.2.840.113549.1.7.6" { return None } k.get(1)?.inner()?.kids()?.get(1)?.kids() })().ok_or_else(bad)?;
                let (Some(alg), Some(body)) = (e.get(1), e.get(2)) else { return Err(bad()) };
                // Parçalı yazılmış veri `[0]` altında ayrı ögelerdir.
                let body: Vec<u8> = if body.tag == 0xa0 { body.kids().ok_or_else(bad)?.iter().flat_map(|o| o.body).copied().collect() } else { body.body.to_vec() };
                open_box(alg, &body, password, &wide).ok_or_else(|| Hata::Say(if top.len() > 2 { "Bu sertifika dosyası okunamadı." } else { "Sertifika parolası yanlış." }.into()))?
            }
        };
        let plain = normal(&plain).ok_or_else(bad)?;
        for bag in first(&plain).and_then(|o| o.kids()).ok_or_else(bad)? {
            let k = bag.kids().ok_or_else(bad)?;
            let (Some(id), Some(v)) = (k.first().and_then(|o| o.oid()), k.get(1).and_then(|o| o.inner())) else { return Err(bad()) };
            match id.as_str() {
                "1.2.840.113549.1.12.10.1.1" => keys.push(Ozel::read(v.raw)),
                "1.2.840.113549.1.12.10.1.2" => { let [alg, body] = v.kids().ok_or_else(bad)?[..] else { return Err(bad()) }; keys.push(Ozel::read(&open_box(&alg, body.body, password, &wide).ok_or_else(bad)?)) }
                "1.2.840.113549.1.12.10.1.3" => certs.extend((|| Sert::read(v.kids()?.get(1)?.inner()?.is(4)?.body))().map(Arc::new)),
                _ => {}
            }
        }
    }
    for k in keys.into_iter().flatten() {
        if let Some(c) = certs.iter().find(|c| k.fits(c)).cloned() { return Ok(Imzaci { cert: c, pool: certs, sign: Box::new(move |d| k.sign(d).ok_or_else(|| ic("imza"))) }) }
    }
    say("Dosyada özel anahtarı olan bir sertifika yok.")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hex(s: &str) -> Vec<u8> { (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect() }
    #[test]
    fn known_keys() {
        // RFC 6070
        assert_eq!(*pbkdf2(Ozet::Sha1, b"password", b"salt", 4096, 20), hex("4b007901b765489abead49d926f721d065a429c1"));
        assert_eq!(*pbkdf2(Ozet::Sha1, b"passwordPASSWORDpassword", b"saltSALTsaltSALTsaltSALTsaltSALTsalt", 4096, 25), hex("3d2eec4fe41c849b80c8d83662c0e44a8b291a964cf2f07038"));
    }
    #[test]
    fn files() {
        for f in ["rsa.p12", "ec.p12", "rsa-eski-bicim.p12", "uzun.p12", "eski.p12"] {
            let b = std::fs::read(format!("{}/../../tests/sahte-sertifika/{f}", env!("CARGO_MANIFEST_DIR"))).unwrap();
            assert!(open(&b, "sahte").is_ok(), "{f}");
            assert!(matches!(open(&b, "yanlış"), Err(Hata::Say(m)) if m == "Sertifika parolası yanlış."), "{f}");
        }
        assert!(matches!(open(b"bozuk", ""), Err(Hata::Say(_))));
    }
}
