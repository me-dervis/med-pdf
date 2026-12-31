//! İptal bilgisi: OCSP yanıtları ve iptal listeleri. Her biri veren kurumca imzalıdır; nereden geldiğine güvenilmez, imzası denetlenir.
use crate::ag_istek::fetch;
use crate::der::{NUL, Oge, first, kids, octets, oid, seq, slim, time, uint};
use crate::sertifika::{Ozet, S, Sert, chain, from_pem, now, read_all};
use crate::tel::Bytes;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Kanit { pub certs: Vec<Bytes>, pub ocsps: Vec<Bytes>, pub crls: Vec<Bytes> }
impl Kanit {
    pub fn merge(all: &[&Kanit]) -> Kanit {
        let unique = |f: fn(&Kanit) -> &Vec<Bytes>| { let mut seen = HashSet::new(); all.iter().flat_map(|k| f(k)).filter(|b| seen.insert(&b.0)).cloned().collect() };
        Kanit { certs: unique(|k| &k.certs), ocsps: unique(|k| &k.ocsps), crls: unique(|k| &k.crls) }
    }
    pub fn certs(&self) -> Vec<S> { read_all(self.certs.iter().map(|b| &b.0)) }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Durum { Good, Unknown, Revoked(i64) }

const MINUTE: i64 = 60_000;
struct Bilgi { revoked: Option<i64>, from: i64, to: i64 }

fn ocsp_fact(der: &[u8], cert: &Sert, issuer: &Sert) -> Option<Bilgi> {
    let outer = first(der)?.kids()?;
    if outer.first()?.body != [0] { return None }
    let [tbs, alg, sig, rest @ ..] = &first(outer.get(1)?.inner()?.kids()?.get(1)?.is(4)?.body)?.kids()?[..] else { return None };
    let f = tbs.kids()?;
    let i = usize::from(f.first()?.tag == 0xa0) + 1; // sürüm ve yanıtlayan
    let made = time(f.get(i)?)?;
    let single = f.get(i + 1)?.is(0x30)?.kids()?.into_iter().filter_map(|s| s.kids()).find(|s| (|| {
        let id = s.first()?.kids()?;
        let h = Ozet::of(&id.first()?.inner()?.oid()?).filter(|h| matches!(h, Ozet::Sha1 | Ozet::Sha256))?;
        Some(slim(id.get(3)?.body) == slim(&cert.serial) && h.hash(&[&issuer.subject]) == id.get(1)?.body && h.hash(&[&issuer.key_bits]) == id.get(2)?.body)
    })() == Some(true))?;
    // Yanıtı ya sertifikayı veren kurum ya da onun bu iş için yetkilendirdiği sertifika imzalar.
    let extra: Vec<Sert> = rest.first().and_then(|o| o.inner()?.kids()).unwrap_or_default().iter().filter_map(|c| Sert::read(c.raw)).collect();
    let (alg, sig) = (alg.inner()?.oid()?, sig.bits()?);
    let ok = issuer.signed(&alg, tbs.raw, sig) || extra.iter().any(|c| c.issued_by(issuer) && c.signed_by(issuer) && c.extended("1.3.6.1.5.5.7.3.9") && (c.from..=c.to).contains(&made) && c.signed(&alg, tbs.raw, sig));
    if !ok { return None }
    let from = time(single.get(2)?)?;
    let to = match single.get(3).filter(|o| o.tag == 0xa0) { Some(o) => time(&o.inner()?)?, None => from + 24 * 60 * MINUTE };
    let state = single.get(1)?;
    match state.tag { 0x80 => Some(Bilgi { revoked: None, from, to }), 0xa1 => Some(Bilgi { revoked: Some(time(&state.inner()?)?), from, to }), _ => None }
}
fn crl_fact(der: &[u8], cert: &Sert, issuer: &Sert) -> Option<Bilgi> {
    let [tbs, alg, sig] = first(der)?.kids()?[..] else { return None };
    let f = tbs.kids()?;
    let mut i = usize::from(f.first()?.tag == 2) + 1; // sürüm ve imza algoritması
    if f.get(i)?.raw != issuer.subject || !issuer.signed(&alg.inner()?.oid()?, tbs.raw, sig.bits()?) { return None }
    let from = time(f.get(i + 1)?)?;
    i += 2;
    let to = match f.get(i).filter(|o| [0x17, 0x18].contains(&o.tag)) { Some(o) => { i += 1; time(o)? } None => from + 24 * 60 * MINUTE };
    let list = f.get(i).filter(|o| o.tag == 0x30);
    if list.is_some() { i += 1 }
    for e in f.get(i).filter(|o| o.tag == 0xa0).map_or(Some(vec![]), |o| o.inner()?.kids())? {
        let parts = e.kids()?;
        if parts.first()?.oid()? != "2.5.29.28" { if parts.get(1)?.tag == 1 && parts[1].body != [0] { return None } continue }
        // Yalnızca bir kısım sertifikayı kapsayan listede bulunmamak, iptal edilmediğini göstermez.
        for s in first(parts.last()?.body)?.kids()? {
            match s.tag {
                0xa0 => {
                    let names = s.inner()?;
                    let uris: Vec<String> = if names.tag == 0xa0 { names.kids()?.iter().filter(|n| n.tag == 0x86).map(|n| String::from_utf8_lossy(n.body).into_owned()).collect() } else { vec![] };
                    if !crl_points(cert).iter().any(|u| uris.contains(u)) { return None }
                }
                0x81 => if cert.ca() { return None }, 0x82 => if !cert.ca() { return None }, _ => return None
            }
        }
    }
    if let Some(l) = list { for r in kids(l.body) {
        let mut k = kids(r?.body);
        if slim(k.next()??.body) == slim(&cert.serial) { return Some(Bilgi { revoked: Some(time(&k.next()??)?), from, to }) }
    } }
    Some(Bilgi { revoked: None, from, to })
}
/// Sertifikanın `at` anındaki durumu.
fn cert_status(cert: &Sert, issuer: &Sert, ev: &Kanit, at: i64) -> Durum {
    let facts: Vec<Bilgi> = ev.ocsps.iter().filter_map(|d| ocsp_fact(&d.0, cert, issuer)).chain(ev.crls.iter().filter_map(|d| crl_fact(&d.0, cert, issuer))).filter(|f| f.from <= now() + 5 * MINUTE).collect();
    if let Some(d) = facts.iter().filter_map(|f| f.revoked).filter(|d| *d <= at).min() { return Durum::Revoked(d) }
    // Kurumlar süresi dolan sertifikaların kaydını silebilir; o tarihten sonraki "temiz" yanıt bir şey kanıtlamaz.
    if facts.iter().any(|f| at <= f.to + 5 * MINUTE && f.from <= cert.to) { Durum::Good } else { Durum::Unknown }
}
/// Kökün altındaki bütün zincirin durumu. Birinin iptali, imza sertifikasını da geçersiz kılar.
pub fn chain_status(cert: &S, pool: &[S], ev: &Kanit, at: i64) -> Durum {
    let extra = ev.certs();
    let c = chain(cert, pool.iter().chain(&extra));
    let all: Vec<Durum> = c.windows(2).map(|w| cert_status(&w[0], &w[1], ev, at)).collect();
    if let Some(r) = all.iter().find(|s| matches!(s, Durum::Revoked(_))) { return *r }
    if !all.is_empty() && c[c.len() - 1].self_signed() && all.iter().all(|s| *s == Durum::Good) { Durum::Good } else { Durum::Unknown }
}

// --- internetten alma

fn urls<'a>(names: impl Iterator<Item = Oge<'a>>) -> Vec<String> {
    names.filter(|n| n.tag == 0x86).map(|n| String::from_utf8_lossy(n.body).into_owned()).filter(|u| { let l = u.to_ascii_lowercase(); l.starts_with("http:") || l.starts_with("https:") }).take(3).collect()
}
fn access(c: &Sert, id: &str) -> Vec<String> {
    let l = c.ext("1.3.6.1.5.5.7.1.1").and_then(|v| first(v)?.kids()).unwrap_or_default();
    urls(l.iter().filter_map(|a| { let k = a.kids()?; (k.first()?.oid()? == id).then_some(*k.get(1)?) }))
}
fn crl_points(c: &Sert) -> Vec<String> {
    let l = c.ext("2.5.29.31").and_then(|v| first(v)?.kids()).unwrap_or_default();
    urls(l.iter().filter_map(|p| { let n = p.kids()?.into_iter().find(|o| o.tag == 0xa0)?.inner()?; if n.tag == 0xa0 { n.kids() } else { None } }).flatten())
}
fn ocsp_request(cert: &Sert, issuer: &Sert) -> Vec<u8> {
    let sha1 = |b: &[u8]| octets(&Ozet::Sha1.hash(&[b]));
    let id = seq(&[&seq(&[&oid("1.3.14.3.2.26"), NUL]), &sha1(&issuer.subject), &sha1(&issuer.key_bits), &uint(&cert.serial)]);
    seq(&[&seq(&[&seq(&[&seq(&[&id])])])])
}
/// Zincirin eksik sertifikalarını ve iptal bilgisini, sertifikalarda yazan kurum adreslerinden alıp `ev` içine ekler.
pub fn gather(cert: &S, pool: &[S], ev: &mut Kanit, at: i64) {
    let build = |ev: &Kanit| { let extra = ev.certs(); chain(cert, pool.iter().chain(&extra)) };
    let mut c = build(ev);
    for _ in 0..4 {
        let last = c[c.len() - 1].clone();
        if last.self_signed() { break }
        if let Some(up) = access(&last, "1.3.6.1.5.5.7.48.2").iter().find_map(|u| Sert::read(&from_pem(&fetch(u, 100_000, 8, None)?))) { ev.certs.push(Bytes(up.raw)) }
        let n = c.len();
        c = build(ev);
        if c.len() == n { break }
    }
    let known: &Kanit = ev;
    let found: Vec<Kanit> = std::thread::scope(|s| {
        let team: Vec<_> = c.windows(2).map(|w| { let (cert, up): (Arc<Sert>, Arc<Sert>) = (w[0].clone(), w[1].clone()); s.spawn(move || {
            let mut out = Kanit::default();
            if cert_status(&cert, &up, known, at) != Durum::Unknown { return out }
            let done = |out: &Kanit| cert_status(&cert, &up, out, at) != Durum::Unknown;
            for u in access(&cert, "1.3.6.1.5.5.7.48.1") {
                if done(&out) { return out }
                if let Some(r) = fetch(&u, 100_000, 8, Some(("application/ocsp-request", &ocsp_request(&cert, &up)))) && ocsp_fact(&r, &cert, &up).is_some() { out.ocsps.push(Bytes(r)) }
            }
            for u in crl_points(&cert) {
                if done(&out) { return out }
                if let Some(r) = fetch(&u, 20_000_000, 8, None).map(|r| from_pem(&r)) && crl_fact(&r, &cert, &up).is_some() { out.crls.push(Bytes(r)) }
            }
            out
        }) }).collect();
        team.into_iter().filter_map(|t| t.join().ok()).collect()
    });
    for f in found { ev.ocsps.extend(f.ocsps); ev.crls.extend(f.crls) }
}
