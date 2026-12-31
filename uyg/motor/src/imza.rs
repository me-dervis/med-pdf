//! İmza süreci: tek bir iş yapıp kapanır. PIN ve anahtar bellekte kalmaz, hatalı kart sürücüsü uygulamayı düşürmez.
use crate::belge::Rect;
use crate::dogrula::{Ham, Kip, timestamp_signer, trust_also, turk_middle, turk_roots, verify_all};
use crate::imzala::{Alan, add_validation, fill, prepare};
use crate::iptal::{Durum, Kanit, chain_status, gather};
use crate::p12::{self, Imzaci};
use crate::sertifika::{Hata, R, S, Sert, chain, ic, info, now, say};
use crate::tel::Bytes;
use crate::{cms, kart};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Kaynak { File { secret: Zeroizing<String> }, Card { library: String, slot: u32, #[serde(rename = "certId")] cert_id: String, secret: Zeroizing<String> } }
#[derive(Deserialize)]
struct Istek { page: usize, rect: Rect, image: Bytes, #[serde(default)] reason: String, #[serde(default)] tsa: String, source: Kaynak, #[serde(default)] certify: Option<i32> }

fn arg<T: DeserializeOwned>(a: &mut [Value], i: usize) -> R<T> { serde_json::from_value(a.get_mut(i).map_or(Value::Null, Value::take)).map_err(|_| ic("Geçersiz istek")) }
fn driver(path: &str) -> R<kart::Surucu> { if !kart::libraries().iter().any(|l| l == path) { return say("Kart sürücüsü bulunamadı.") } kart::Surucu::open(path) }
/// Kartların çoğunda yalnızca kişisel sertifika bulunur; üstündeki halkalar buradan tamamlanır.
fn with_known(pool: &[S]) -> Vec<S> { pool.iter().chain(turk_middle()).chain(turk_roots()).cloned().collect() }

fn sign(pdf: &[u8], r: &Istek, file: Option<Bytes>) -> R<Value> {
    let mut ev = Kanit::default();
    let (mut known, mut made, mut path) = (false, vec![], vec![]);
    let mut run = |key: &Imzaci| -> R<Vec<u8>> {
        let i = info(&key.cert);
        if let Some(p) = i.problem { return say(p) }
        // Kuruma ulaşılamazsa imza yine atılır; iptal edildiği kesinse atılmaz.
        let pool = with_known(&key.pool);
        gather(&key.cert, &pool, &mut ev, now());
        match chain_status(&key.cert, &pool, &ev, now()) {
            Durum::Revoked(at) => { let d = chrono::DateTime::from_timestamp_millis(at).unwrap_or_default().with_timezone(&chrono::Local); return say(format!("Sertifika {} tarihinde iptal edilmiş. Bu sertifikayla imza atılamaz.", d.format("%d.%m.%Y"))) }
            s => known = s == Durum::Good
        }
        let extra = ev.certs();
        path = chain(&key.cert, pool.iter().chain(&extra));
        let size = 8192 + path.iter().map(|c| c.raw.len()).sum::<usize>() + if r.tsa.is_empty() { 0 } else { 20480 };
        let h = prepare(pdf, &Alan { page: r.page, rect: r.rect, image: &r.image.0, name: &i.name, reason: &r.reason, certify: r.certify.filter(|c| (1..=3).contains(c)).unwrap_or(0) }, size)?;
        let key = Imzaci { cert: key.cert.clone(), pool: path[1..].to_vec(), sign: Box::new(|d| (key.sign)(d)) };
        made = cms::build(&h.digest, &key, &r.tsa)?;
        fill(h, &made)
    };
    let signed = match &r.source {
        Kaynak::File { secret } => run(&p12::open(&file.ok_or_else(|| ic("Sertifika dosyası yok"))?.0, secret)?)?,
        Kaynak::Card { library, slot, cert_id, secret } => kart::with_key(&driver(library)?, *slot, cert_id, secret, run)?
    };
    let plain = |pdf: Vec<u8>| Ok(json!({ "pdf": Bytes(pdf), "longTerm": false }));
    // Uzun süreli doğrulama, imza anını kanıtlayan bir zaman damgası olmadan anlam taşımaz.
    let Some(tsa) = (if r.tsa.is_empty() || !known { None } else { timestamp_signer(&made)? }) else { return plain(signed) };
    let pool = with_known(&tsa.pool);
    gather(&tsa.cert, &pool, &mut ev, now());
    let extra = ev.certs();
    let mut all = ev.clone();
    all.certs = path.iter().chain(&chain(&tsa.cert, pool.iter().chain(&extra))).map(|c| Bytes(c.raw.clone())).collect();
    match add_validation(&signed, &Kanit::merge(&[&all])) {
        Ok(pdf) => Ok(json!({ "pdf": Bytes(pdf), "longTerm": chain_status(&tsa.cert, &pool, &ev, now()) == Durum::Good })),
        Err(Hata::Say(e) | Hata::Ic(e)) => { eprintln!("Doğrulama verisi eklenemedi: {e}"); plain(signed) }
    }
}
pub fn run(op: &str, mut a: Vec<Value>) -> R<Value> {
    match op {
        "libraries" => Ok(json!(kart::libraries())),
        "certificate" => {
            let Some(c) = Sert::open(&arg::<Bytes>(&mut a, 0)?.0) else { return say("Bu dosyada bir sertifika bulunamadı.") };
            let id = c.print().iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":");
            Ok(json!({ "id": id, "name": c.name(), "issuer": c.issuer_name(), "validTo": c.to, "der": Bytes(c.raw) }))
        }
        "cards" => { let p: String = arg(&mut a, 0)?; Ok(json!(kart::list(&driver(&p)?, &p)?)) }
        "fileInfo" => { let (b, p) = (arg::<Bytes>(&mut a, 0)?, Zeroizing::new(arg::<String>(&mut a, 1)?)); Ok(json!(info(&p12::open(&b.0, &p)?.cert))) }
        "verify" => { trust_also(&arg::<Option<Vec<Bytes>>>(&mut a, 4)?.unwrap_or_default()); Ok(json!(verify_all(&arg::<Bytes>(&mut a, 0)?.0, &arg::<Vec<Ham>>(&mut a, 1)?, arg::<Kip>(&mut a, 2)?, &arg::<Option<Kanit>>(&mut a, 3)?.unwrap_or_default()))) }
        "sign" => sign(&arg::<Bytes>(&mut a, 0)?.0, &arg(&mut a, 1)?, arg(&mut a, 2)?),
        #[cfg(feature = "sinama")]
        _ if op.starts_with('_') => sinama::run(op, a),
        _ => Err(ic("Geçersiz iş"))
    }
}
/// Testlerin tek tek denediği parçalar; dağıtılan sürümde bulunmaz.
#[cfg(feature = "sinama")]
mod sinama {
    use super::*;
    use crate::dogrula::{pdf_time, reaches_root, use_roots};
    use crate::revizyon::{later, scan};
    use crate::sertifika::read_all;
    use std::sync::Arc;
    fn certs(a: &mut [Value], i: usize) -> R<Vec<S>> { Ok(read_all(arg::<Vec<Bytes>>(a, i)?.iter().map(|b| &b.0))) }
    fn one(a: &mut [Value], i: usize) -> R<S> { Sert::read(&arg::<Bytes>(a, i)?.0).map(Arc::new).ok_or_else(|| ic("sertifika")) }
    fn raw(l: &[S]) -> Value { json!(l.iter().map(|c| Bytes(c.raw.clone())).collect::<Vec<_>>()) }
    fn state(d: Durum) -> Value { match d { Durum::Good => json!({ "state": "good" }), Durum::Unknown => json!({ "state": "unknown" }), Durum::Revoked(at) => json!({ "state": "revoked", "at": at }) } }
    pub fn run(op: &str, a: Vec<Value>) -> R<Value> {
        let mut a = a;
        // İlk iki değer: tanınacak kökler (ya da boş) ve şimdiki an.
        if let Some(r) = arg::<Option<Vec<Bytes>>>(&mut a, 0)? { use_roots(Some(read_all(r.iter().map(|b| &b.0)))) }
        crate::sertifika::CLOCK.store(arg::<f64>(&mut a, 1)? as i64, std::sync::atomic::Ordering::Relaxed);
        let a = &mut a[2..];
        match op {
            "_p12" => { let k = p12::open(&arg::<Bytes>(a, 0)?.0, &arg::<String>(a, 1)?)?; Ok(json!({ "cert": Bytes(k.cert.raw.clone()), "pool": raw(&k.pool) })) }
            "_info" => Ok(json!(info(&*one(a, 0)?))),
            "_chain" => { let pool = certs(a, 1)?; Ok(raw(&chain(&one(a, 0)?, &pool))) }
            "_prepare" => {
                #[derive(Deserialize)]
                struct F { page: usize, rect: Rect, image: Bytes, name: String, #[serde(default)] reason: String, #[serde(default)] certify: Option<i32> }
                let (f, size): (F, usize) = (arg(a, 1)?, arg(a, 2)?);
                let h = prepare(&arg::<Bytes>(a, 0)?.0, &Alan { page: f.page, rect: f.rect, image: &f.image.0, name: &f.name, reason: &f.reason, certify: f.certify.unwrap_or(0) }, size)?;
                Ok(json!({ "out": Bytes(h.out), "open": h.open, "digest": Bytes(h.digest) }))
            }
            "_cms" => { let mut k = p12::open(&arg::<Bytes>(a, 1)?.0, &arg::<String>(a, 2)?)?; k.pool = certs(a, 3)?; Ok(json!(Bytes(cms::build(&arg::<Bytes>(a, 0)?.0, &k, &arg::<String>(a, 4)?)?))) }
            "_dss" => Ok(json!(Bytes(add_validation(&arg::<Bytes>(a, 0)?.0, &arg(a, 1)?)?))),
            "_tsa" => Ok(timestamp_signer(&arg::<Bytes>(a, 0)?.0)?.map_or(Value::Null, |c| json!({ "cert": Bytes(c.cert.raw.clone()), "pool": raw(&c.pool) }))),
            "_status" => Ok(state(chain_status(&one(a, 0)?, &certs(a, 1)?, &arg(a, 2)?, arg::<f64>(a, 3)? as i64))),
            "_gather" => { let mut ev = arg(a, 2)?; gather(&one(a, 0)?, &certs(a, 1)?, &mut ev, arg::<f64>(a, 3)? as i64); Ok(json!(ev)) }
            "_later" => { let b = arg::<Bytes>(a, 0)?.0; let d = scan(&b)?; Ok(json!(later(&b, arg(a, 1)?, &d))) }
            "_time" => Ok(json!(pdf_time(&arg::<String>(a, 0)?))),
            "_reaches" => Ok(json!(reaches_root(&one(a, 0)?, &certs(a, 1)?))),
            "_verify" => { trust_also(&arg::<Vec<Bytes>>(a, 4)?); Ok(json!(verify_all(&arg::<Bytes>(a, 0)?.0, &arg::<Vec<Ham>>(a, 1)?, arg(a, 2)?, &arg(a, 3)?))) }
            // NSS'in yazılımsal kartı; `init` onun başlatma metnidir.
            "_card" | "_cardCms" => {
                let (lib, init): (String, String) = (arg(a, 0)?, arg(a, 1)?);
                let s = kart::Surucu::open_nss(&lib, &init)?;
                if op == "_card" { return Ok(json!(kart::list(&s, &lib)?)) }
                let (digest, slot, id, pin): (Bytes, u32, String, String) = (arg(a, 2)?, arg(a, 3)?, arg(a, 4)?, arg(a, 5)?);
                Ok(json!(Bytes(kart::with_key(&s, slot, &id, &pin, |k| cms::build(&digest.0, k, ""))?)))
            }
            _ => Err(ic("Geçersiz iş"))
        }
    }
}
