//! İmza denetimi: imzanın sağlamlığı, sertifika zinciri, zaman damgası, iptal durumu ve sonradan yapılan değişiklikler.
use crate::cms::{Cms, Damga, Saglam, check_timestamp, parse};
use crate::der::first;
use crate::iptal::{Durum, Kanit, chain_status, gather};
use crate::revizyon::{Sonra, dss, later, scan};
use crate::sertifika::{Hata, R, S, chain, ic, now, read_all};
use crate::tel::Bytes;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Ham { pub byte_range: Vec<i64>, pub contents: Bytes, pub sub_filter: String, #[serde(default)] pub reason: String, #[serde(default)] pub time: String, #[serde(default)] pub doc_mdp: i32 }
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kip { Offline, Auto, Force }
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Rapor {
    pub state: &'static str, pub detail: String, pub name: String, pub issuer: String, pub reason: String, pub certified: i32, pub time: Option<i64>, pub time_source: Option<&'static str>,
    pub later: Sonra, pub cert_in_date: bool, pub trusted: bool, pub revocation: &'static str, pub revoked_at: Option<i64>, pub long_term: bool, pub weak: bool
}

/// Türkiye'deki elektronik sertifika hizmet sağlayıcılarının sertifikaları.
fn turkish(groups: [&str; 2]) -> Vec<S> {
    let v: serde_json::Value = serde_json::from_str(include_str!("../../../src/signer/turk-kokleri.json")).expect("kökler");
    let der: Vec<Vec<u8>> = groups.iter().flat_map(|g| v[*g].as_array().unwrap()).map(|c| base64::engine::general_purpose::STANDARD.decode(c["der"].as_str().unwrap()).unwrap()).collect();
    read_all(&der)
}
pub fn turk_roots() -> &'static [S] { static L: OnceLock<Vec<S>> = OnceLock::new(); L.get_or_init(|| turkish(["kokler", "maliMuhurKokleri"])) }
/// Kişisel sertifika ile kök arasındaki halkalar. Tek başlarına güven vermezler; zinciri tamamlarlar.
pub fn turk_middle() -> &'static [S] { static L: OnceLock<Vec<S>> = OnceLock::new(); L.get_or_init(|| turkish(["altKokler", "maliMuhurAltKokleri"])) }

static ROOTS: Mutex<Option<Vec<S>>> = Mutex::new(None);
/// Testler sahte kökü tanıtmak için kullanır.
#[cfg(any(test, feature = "sinama"))]
pub fn use_roots(r: Option<Vec<S>>) { *ROOTS.lock().unwrap() = r }
/// İşletim sisteminin tanıdığı kökler ile Türkiye'deki e-imza kurumlarının kökleri.
pub fn roots() -> Vec<S> {
    ROOTS.lock().unwrap().get_or_insert_with(|| {
        let system: Vec<Vec<u8>> = rustls_native_certs::load_native_certs().certs.iter().map(|c| c.to_vec()).collect();
        read_all(&system).into_iter().chain(turk_roots().iter().cloned()).collect()
    }).clone()
}
/// Kullanıcının tercihlerde tanıttığı sertifikalar.
pub fn trust_also(extra: &[Bytes]) { let mut r = roots(); r.extend(read_all(extra.iter().map(|b| &b.0))); *ROOTS.lock().unwrap() = Some(r) }
/// Zincir kurarken yararlanılan sertifikalar. Yalnızca kökler güven verir.
fn helpers() -> Vec<S> { let mut r = roots(); r.extend(turk_middle().iter().cloned()); r }
pub fn reaches_root(cert: &S, pool: &[S]) -> bool {
    let known = roots();
    let prints: HashSet<&[u8]> = known.iter().map(|c| &c.raw[..]).collect();
    chain(cert, pool.iter().chain(&known).chain(turk_middle())).iter().any(|c| prints.contains(&c.raw[..]))
}
/// Tanınan bir köke bağlı ve zaman damgası için verilmiş sertifika.
fn trusted_tsa(c: &Cms) -> bool { c.cert.extended("1.3.6.1.5.5.7.3.8") && reaches_root(&c.cert, &c.pool) }

/// PDF tarihi: `D:20261224183000+03'00'`
pub fn pdf_time(s: &str) -> Option<i64> {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let m = R.get_or_init(|| regex::Regex::new(r"^D?:?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:([+-])(\d\d)'?(\d\d)?)?").unwrap()).captures(s)?;
    let n = |i: usize, d: i64| m.get(i).map_or(d, |x| x.as_str().parse().unwrap());
    let off = (n(8, 0) * 60 + n(9, 0)) * if m.get(7).is_some_and(|x| x.as_str() == "-") { -1 } else { 1 };
    let day = chrono::NaiveDate::from_ymd_opt(n(1, 0) as i32, 1, 1)?.checked_add_months(chrono::Months::new((n(2, 1) - 1).max(0) as u32))?;
    Some(day.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis() + ((n(3, 1) - 1) * 86400 + n(4, 0) * 3600 + n(5, 0) * 60 + n(6, 0)) * 1000 - off * 60_000)
}

struct Bakilan { report: Rapor, signer: Option<Cms>, tsa: Option<Cms> }
/// Acrobat'ın imzanın içine koyduğu iptal bilgisi.
fn inside(c: &Cms) -> Kanit {
    let mut ev = Kanit { certs: c.pool.iter().map(|x| Bytes(x.raw.clone())).collect(), ..Default::default() };
    for g in c.signed_attribute("1.2.840.113583.1.1.8").and_then(|v| first(v)?.kids()).unwrap_or_default() {
        let to = match g.tag { 0xa0 => &mut ev.crls, 0xa1 => &mut ev.ocsps, _ => continue };
        to.extend(g.inner().and_then(|l| l.kids()).unwrap_or_default().iter().map(|o| Bytes(o.raw.to_vec())));
    }
    ev
}
#[derive(Serialize)]
pub struct Sonuc { pub reports: Vec<Rapor>, pub evidence: Kanit }
/// Bütün imzaları, aralarındaki değişiklikleri ve iptal durumunu denetler. `evidence`, oturum boyunca biriken iptal bilgisidir.
pub fn verify_all(pdf: &[u8], raws: &[Ham], mode: Kip, evidence: &Kanit) -> Sonuc {
    let mut all: Vec<Bakilan> = raws.iter().map(|r| examine(pdf, r)).collect();
    let ends: Vec<i64> = raws.iter().map(|r| if let [_, _, c, d] = r.byte_range[..] { c.saturating_add(d) } else { 0 }).collect();
    let parts: Vec<Kanit> = all.iter().flat_map(|x| x.signer.iter().chain(&x.tsa)).map(inside).collect();
    let mut embedded = Kanit::merge(&parts.iter().collect::<Vec<_>>());
    if all.iter().any(|x| x.report.later != Sonra::None) {
        match scan(pdf) {
            Ok(d) => {
                embedded = Kanit::merge(&[&embedded, &dss(&d)]);
                for (x, end) in all.iter_mut().zip(&ends) { if x.report.later != Sonra::None && x.report.state == "ok" { x.report.later = later(pdf, *end as usize, &d) } }
            }
            Err(Hata::Say(e) | Hata::Ic(e)) => eprintln!("Belge yapısı okunamadı: {e}")
        }
    }
    let mut fetched = Kanit::merge(&[evidence]);
    let (now, helpers, roots) = (now(), helpers(), roots());
    let with = |p: &Cms, more: &[S]| -> Vec<S> { p.pool.iter().chain(more).cloned().collect() };
    let ask = |p: &Cms, at: i64, fetched: &mut Kanit| {
        let certs = embedded.certs();
        if mode == Kip::Offline || (mode == Kip::Auto && !reaches_root(&p.cert, &with(p, &certs))) { return }
        if chain_status(&p.cert, &with(p, &helpers), &Kanit::merge(&[&embedded, fetched]), at) != Durum::Good { gather(&p.cert, &with(p, &[&certs[..], &helpers].concat()), fetched, at) }
    };
    // `strict`: ara sertifikalar da belgeden gelmeli; başka programlar bizim listemizi bilmez.
    let status = |p: &Cms, ev: &Kanit, at: i64, strict: bool| chain_status(&p.cert, &with(p, if strict { &roots } else { &helpers }), ev, at);
    // İmzanın o tarihte var olduğunu kanıtlayan, tanınan kurumlardan damgalar: (damga, zaman, son, imza sırası, belge damgası mı).
    struct Kanitli { p: Cms, time: i64, end: i64, own: usize, whole: bool }
    let stamps: Vec<Kanitli> = all.iter().enumerate().filter(|(_, x)| x.report.state == "ok" && x.report.time_source == Some("timestamp")).filter_map(|(i, x)| {
        let whole = raws[i].sub_filter == "ETSI.RFC3161";
        Some(Kanitli { p: if whole { &x.signer } else { &x.tsa }.clone()?, time: x.report.time?, end: ends[i], own: i, whole })
    }).collect();
    for s in &stamps { ask(&s.p, now, &mut fetched) }
    for (i, x) in all.iter_mut().enumerate() {
        let (r, Some(p)) = (&mut x.report, &x.signer) else { continue };
        if r.state != "ok" { continue }
        // Belgenin kendi damgası kendini kanıtlamaz.
        let covering: Vec<&Kanitli> = stamps.iter().filter(|s| if s.own == i { !s.whole } else { s.end > ends[i] && s.whole }).collect();
        let proof = |ev: &Kanit, strict: bool| -> Option<i64> {
            // Tek başına yeten kanıtta damganın kendi zinciri de belgedeki verilerle doğrulanabilmeli.
            covering.iter().filter(|s| { let st = status(&s.p, ev, if strict { s.time } else { now }, strict); if strict { st == Durum::Good } else { !matches!(st, Durum::Revoked(_)) } }).map(|s| s.time).min()
        };
        // Güvenilir damga yoksa imzacının yazdığı saate dayanılmaz: sertifikanın bugünkü durumu geçerlidir.
        let at = proof(&Kanit::merge(&[&embedded, &fetched]), false).unwrap_or(now);
        ask(p, at, &mut fetched);
        let s = status(p, &Kanit::merge(&[&embedded, &fetched]), at, false);
        (r.revocation, r.revoked_at) = match s { Durum::Good => ("good", None), Durum::Unknown => ("unknown", None), Durum::Revoked(d) => ("revoked", Some(d)) };
        r.trusted = r.trusted || p.cert.for_documents() && reaches_root(&p.cert, &with(p, &[embedded.certs(), fetched.certs()].concat()));
        r.long_term = r.trusted && proof(&embedded, true).is_some_and(|t| status(p, &embedded, t, true) == Durum::Good);
    }
    Sonuc { reports: all.into_iter().map(|x| x.report).collect(), evidence: fetched }
}

fn examine(pdf: &[u8], raw: &Ham) -> Bakilan {
    let time = pdf_time(&raw.time);
    let mut out = Rapor { state: "unknown", detail: String::new(), name: String::new(), issuer: String::new(), reason: raw.reason.clone(), certified: raw.doc_mdp.max(0), time, time_source: time.map(|_| "signer"),
        later: Sonra::Other, cert_in_date: false, trusted: false, revocation: "unknown", revoked_at: None, long_term: false, weak: false };
    let end = |r: &Rapor, state: &'static str, detail: &str| Bakilan { report: Rapor { state, detail: detail.into(), ..r.clone() }, signer: None, tsa: None };
    // Kapsam dışında yalnızca imzanın kendisi kalabilir; aksi, belgeye gizli içerik eklenmesine izin verir.
    let area = (|| {
        let [0, b, c, d] = raw.byte_range[..] else { return None };
        let n = pdf.len() as i64;
        if b <= 0 || c <= b || d < 0 || c.checked_add(d)? > n { return None }
        let (b, c, d) = (b as usize, c as usize, d as usize);
        if pdf[b] != b'<' || pdf[c - 1] != b'>' { return None }
        let hex: Vec<u8> = pdf[b + 1..c - 1].iter().filter(|x| !crate::oku::space(**x) && **x != 11).map(|x| (*x as char).to_digit(16).map(|v| v as u8)).collect::<Option<_>>()?;
        let held: Vec<u8> = hex.chunks_exact(2).map(|p| p[0] << 4 | p[1]).collect();
        (held.get(..raw.contents.0.len()) == Some(&raw.contents.0)).then_some((b, c, c + d))
    })();
    let Some((b, c, e)) = area else { return end(&out, "broken", "İmzanın kapsadığı alan geçersiz.") };
    if pdf[e..].iter().all(|x| crate::oku::space(*x)) { out.later = Sonra::None }
    let covered = [&pdf[..b], &pdf[c..e]];

    let r = (|| -> R<Bakilan> {
        let p = parse(&raw.contents.0)?;
        let mut tsa = None;
        (out.name, out.issuer) = (p.cert.name(), p.cert.issuer_name());
        match raw.sub_filter.as_str() {
            "ETSI.RFC3161" => {
                let t = Damga::read(&p)?;
                if !t.of(&covered) { return Ok(end(&out, "broken", "Belge damgalandıktan sonra değiştirilmiş.")) }
                if p.intact(|h| h.hash(&[p.content.as_deref().unwrap_or(&[])])) != Saglam::Ok { return Ok(end(&out, "broken", "Zaman damgası bozuk.")) }
                (out.time, out.time_source) = (Some(t.time), Some(if trusted_tsa(&p) { "timestamp" } else { "unknown-tsa" }));
            }
            "ETSI.CAdES.detached" | "adbe.pkcs7.detached" => {
                match p.intact(|h| h.hash(&covered)) {
                    Saglam::Ok => {}
                    Saglam::Content => return Ok(end(&out, "broken", "Belge imzalandıktan sonra değiştirilmiş.")),
                    Saglam::Signature => return Ok(end(&out, "broken", "İmza bu sertifikayla eşleşmiyor."))
                }
                if let Some(token) = p.token() {
                    let Ok((c, d)) = check_timestamp(token, &p.signature) else { return Ok(end(&out, "broken", "Zaman damgası bozuk.")) };
                    (out.time, out.time_source) = (Some(d.time), Some(if trusted_tsa(&c) { "timestamp" } else { "unknown-tsa" }));
                    tsa = Some(c);
                } else if let Some(t) = p.signing_time() { (out.time, out.time_source) = (Some(t), Some("signer")) }
            }
            _ => return Ok(end(&out, "unknown", "Bu imza biçimi desteklenmiyor."))
        }
        let at = out.time.unwrap_or_else(now);
        out.cert_in_date = (p.cert.from..=p.cert.to).contains(&at);
        out.weak = p.weak();
        out.trusted = p.cert.for_documents() && reaches_root(&p.cert, &p.pool);
        Ok(Bakilan { report: Rapor { state: "ok", ..out.clone() }, signer: Some(p), tsa })
    })();
    r.unwrap_or_else(|e| { let (Hata::Say(m) | Hata::Ic(m)) = e; eprintln!("İmza okunamadı: {m}"); end(&out, "unknown", "İmza verisi okunamadı.") })
}
/// İmzanın zaman damgasını veren sertifika.
pub fn timestamp_signer(cms: &[u8]) -> R<Option<Cms>> { parse(cms)?.token().map(parse).transpose().map_err(|_| ic("Zaman damgası okunamadı")) }
