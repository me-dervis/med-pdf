//! PKCS#11: akıllı kart ve token sürücüleri. PIN en çok bir kez denenir, bellekte tutulmaz.
use crate::der::{seq, uint};
use crate::p12::Imzaci;
use crate::sertifika::{CertInfo, Hata, Ozet, R, S, Sert, digest_info, info, say, sha256};
use libloading::Library;
use serde::Serialize;
use std::ffi::{c_ulong as Ul, c_void};
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::Arc;

/// Bilinen kart ve token sürücüleri. Yalnızca bu konumlardan yüklenir.
pub fn libraries() -> Vec<String> {
    #[cfg(windows)]
    let list: Vec<String> = {
        let dir = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.into());
        let system = dir("SystemRoot", "C:\\Windows");
        ["akisp11.dll", "eTPKCS11.dll", "aetpkss1.dll", "siecap11.dll", "idprimepkcs11.dll"].iter().map(|n| format!("{system}\\System32\\{n}"))
            .chain([format!("{}\\OpenSC Project\\OpenSC\\pkcs11\\opensc-pkcs11.dll", dir("ProgramFiles", "C:\\Program Files"))]).collect()
    };
    #[cfg(target_os = "macos")]
    let list: Vec<String> = ["/usr/local/lib/libakisp11.dylib", "/Library/Frameworks/eToken.framework/Versions/Current/libeToken.dylib", "/usr/local/lib/libaetpkss.dylib", "/Library/OpenSC/lib/opensc-pkcs11.so"].map(String::from).to_vec();
    #[cfg(not(any(windows, target_os = "macos")))]
    let list: Vec<String> = ["/usr/lib/libakisp11.so", "/usr/local/lib/libakisp11.so", "/usr/lib/libeTPkcs11.so", "/usr/lib/libeToken.so", "/usr/lib/libaetpkss.so", "/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so"].map(String::from).into_iter()
        .chain([format!("{}/.akis/libakisp11.so", std::env::var("HOME").unwrap_or_default())]).collect();
    list.into_iter().filter(|p| Path::new(p).exists()).collect()
}

// Windows'ta yapılar 1 bayta sıkıştırılır.
#[cfg_attr(windows, repr(C, packed))]
#[cfg_attr(not(windows), repr(C))]
#[derive(Clone, Copy)]
struct Nitelik { kind: Ul, value: *mut c_void, len: Ul }
#[cfg_attr(windows, repr(C, packed))]
#[cfg_attr(not(windows), repr(C))]
struct Tablo { version: [u8; 2], f: [*const c_void; 68] }

const CLASS: Ul = 0;
const TOKEN: Ul = 1;
const VALUE: Ul = 0x11;
const ID: Ul = 0x102;
const ALWAYS_AUTH: Ul = 0x202;
const CERT: Ul = 1;
const PRIVATE: Ul = 3;
/// Sürücünün döndürdüğü hata kodu ya da kendi hatamız.
enum Ariza { Kod(Ul), Biz(Hata) }
type K<T> = Result<T, Ariza>;
fn check(rv: Ul) -> K<()> { if rv == 0 { Ok(()) } else { Err(Ariza::Kod(rv)) } }
fn explain(e: Ariza) -> Hata {
    let code = match e { Ariza::Kod(c) => c, Ariza::Biz(h) => return h };
    Hata::Say(match code {
        0xa0 => "PIN yanlış. Kart, birkaç yanlış denemeden sonra kilitlenir.".into(), 0xa1 => "PIN geçersiz karakter içeriyor.".into(), 0xa2 => "PIN uzunluğu hatalı.".into(),
        0xa3 => "PIN süresi dolmuş. Kart üreticisinin uygulamasından yenile.".into(), 0xa4 => "Kart kilitli. PUK ile açman gerekiyor.".into(),
        0x30 => "Kart okunamadı. Çıkarıp yeniden tak.".into(), 0x32 => "Kart çıkarıldı.".into(), 0xe0 => "Kart takılı değil.".into(), 0x50 => "İşlem iptal edildi.".into(),
        c => format!("Kart işlemi tamamlanamadı (hata 0x{c:x}).")
    })
}

pub struct Surucu { t: *const Tablo, _lib: Option<Library> }
/// İşlev tablosundaki `$i` sıralı işlevi çağırır.
macro_rules! call { ($s:expr, $i:expr; $($v:expr => $t:ty),*) => { unsafe { check(std::mem::transmute::<*const c_void, unsafe extern "C" fn($($t),*) -> Ul>((*$s.t).f[$i])($($v),*)) } } }
impl Surucu {
    pub fn open(path: &str) -> R<Surucu> {
        let bad = || Hata::Say("Kart sürücüsü başlatılamadı. Kart yazılımını yeniden kurmayı dene.".into());
        unsafe {
            let lib = Library::new(path).map_err(|_| bad())?;
            let list = *lib.get::<unsafe extern "C" fn(*mut *const Tablo) -> Ul>(b"C_GetFunctionList\0").map_err(|_| bad())?;
            Surucu::start(list, Some(lib), null_mut()).map_err(|_| bad())
        }
    }
    unsafe fn start(list: unsafe extern "C" fn(*mut *const Tablo) -> Ul, lib: Option<Library>, init: *mut c_void) -> K<Surucu> {
        let mut t = null();
        check(unsafe { list(&mut t) })?;
        let s = Surucu { t, _lib: lib };
        call!(s, 0; init => *mut c_void)?;
        Ok(s)
    }
    /// Firefox'un yazılımsal kart modülü; testlerde gerçek kartın yerine geçer.
    #[cfg(feature = "sinama")]
    pub fn open_nss(path: &str, text: &str) -> R<Surucu> {
        let text = std::ffi::CString::new(text).unwrap();
        // 4 işlev, bayraklar, parametre metni, ayrılmış alan
        let mut raw = [0u8; 64];
        #[cfg(windows)]
        { raw[32..36].copy_from_slice(&2u32.to_le_bytes()); raw[36..44].copy_from_slice(&(text.as_ptr() as u64).to_le_bytes()); }
        #[cfg(not(windows))]
        { raw[32..40].copy_from_slice(&2u64.to_le_bytes()); raw[40..48].copy_from_slice(&(text.as_ptr() as u64).to_le_bytes()); }
        unsafe {
            let lib = Library::new(path).map_err(|_| crate::sertifika::ic("NSS açılmadı"))?;
            let list = *lib.get::<unsafe extern "C" fn(*mut *const Tablo) -> Ul>(b"C_GetFunctionList\0").map_err(|_| crate::sertifika::ic("NSS eksik"))?;
            Surucu::start(list, Some(lib), raw.as_mut_ptr().cast()).map_err(explain)
        }
    }
    fn slots(&self) -> K<Vec<Ul>> {
        let mut n: Ul = 0;
        call!(self, 4; 1 => u8, null_mut() => *mut Ul, &mut n => *mut Ul)?;
        if n == 0 { return Ok(vec![]) }
        let mut l = vec![0 as Ul; n as usize];
        call!(self, 4; 1 => u8, l.as_mut_ptr() => *mut Ul, &mut n => *mut Ul)?;
        l.truncate(n as usize);
        Ok(l)
    }
    /// Kartın adı ve durum imleri.
    fn token(&self, slot: Ul) -> K<(String, u32)> {
        // label[32] manufacturer[32] model[16] serial[16] flags
        let mut b = [0u64; 64];
        call!(self, 6; slot => Ul, b.as_mut_ptr().cast() => *mut c_void)?;
        let b: Vec<u8> = b.iter().flat_map(|x| x.to_ne_bytes()).collect();
        Ok((String::from_utf8_lossy(&b[..32]).trim_end_matches(['\0', ' ']).into(), u32::from_ne_bytes(b[96..100].try_into().unwrap())))
    }
    fn session(&self, slot: Ul) -> K<Oturum<'_>> {
        let mut h: Ul = 0;
        call!(self, 12; slot => Ul, 4 => Ul, null_mut() => *mut c_void, null_mut() => *mut c_void, &mut h => *mut Ul)?;
        Ok(Oturum { s: self, h, logged: false.into() })
    }
}
impl Drop for Surucu { fn drop(&mut self) { let _ = call!(self, 1; null_mut() => *mut c_void); } }

struct Oturum<'a> { s: &'a Surucu, h: Ul, logged: std::cell::Cell<bool> }
impl Drop for Oturum<'_> { fn drop(&mut self) { if self.logged.get() { let _ = call!(self.s, 19; self.h => Ul); } let _ = call!(self.s, 13; self.h => Ul); } }
impl Oturum<'_> {
    fn find(&self, attrs: &[(Ul, &[u8])]) -> K<Vec<Ul>> {
        let mut t: Vec<Nitelik> = attrs.iter().map(|(k, v)| Nitelik { kind: *k, value: v.as_ptr() as *mut c_void, len: v.len() as Ul }).collect();
        call!(self.s, 26; self.h => Ul, t.as_mut_ptr() => *mut Nitelik, t.len() as Ul => Ul)?;
        let (mut l, mut n) = ([0 as Ul; 64], 0 as Ul);
        let r = call!(self.s, 27; self.h => Ul, l.as_mut_ptr() => *mut Ul, 64 => Ul, &mut n => *mut Ul);
        let end = call!(self.s, 28; self.h => Ul);
        r.and(end)?;
        Ok(l[..(n as usize).min(64)].to_vec())
    }
    fn attribute(&self, o: Ul, kind: Ul) -> K<Vec<u8>> {
        let mut b = vec![0u8; 8192];
        let mut t = Nitelik { kind, value: b.as_mut_ptr().cast(), len: b.len() as Ul };
        call!(self.s, 24; self.h => Ul, o => Ul, &mut t => *mut Nitelik, 1 => Ul)?;
        b.truncate(t.len as usize);
        Ok(b)
    }
    /// `pin` yoksa PIN okuyucunun kendi tuşlarından girilir.
    fn login(&self, user: Ul, pin: Option<&str>) -> K<()> {
        call!(self.s, 18; self.h => Ul, user => Ul, pin.map_or(null(), |p| p.as_ptr()) => *const u8, pin.map_or(0, |p| p.len() as Ul) => Ul)?;
        self.logged.set(true);
        Ok(())
    }
    fn sign(&self, key: Ul, mechanism: Ul, data: &[u8], again: &dyn Fn() -> K<()>) -> K<Vec<u8>> {
        let mut m = Nitelik { kind: mechanism, value: null_mut(), len: 0 }; // CK_MECHANISM aynı düzendedir
        call!(self.s, 42; self.h => Ul, &mut m => *mut Nitelik, key => Ul)?;
        again()?;
        let (mut out, mut n) = (vec![0u8; 1024], 1024 as Ul);
        call!(self.s, 43; self.h => Ul, data.as_ptr() => *const u8, data.len() as Ul => Ul, out.as_mut_ptr() => *mut u8, &mut n => *mut Ul)?;
        out.truncate(n as usize);
        Ok(out)
    }
    fn certificates(&self) -> K<Vec<(Vec<u8>, S)>> {
        let l = self.find(&[(CLASS, &CERT.to_ne_bytes()), (TOKEN, &[1])])?;
        Ok(l.into_iter().filter_map(|o| Some((self.attribute(o, ID).ok()?, Arc::new(Sert::read(&self.attribute(o, VALUE).ok()?)?)))).collect())
    }
}
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }

const PINPAD: u32 = 0x100;
const LOW: u32 = 0x10000;
const LAST: u32 = 0x20000;
const LOCKED: u32 = 0x40000;
#[derive(Serialize)]
pub struct CardCert { id: String, #[serde(flatten)] info: CertInfo }
#[derive(Serialize)]
pub struct Card { library: String, slot: Ul, label: String, certs: Vec<CardCert>, pinpad: bool, pin: &'static str }
/// Takılı kartları ve üzerindeki imza sertifikalarını okur. PIN istemez, PIN denemesi yapmaz.
pub fn list(s: &Surucu, library: &str) -> R<Vec<Card>> {
    Ok(s.slots().map_err(explain)?.into_iter().filter_map(|slot| (|| -> K<Card> {
        let (label, f) = s.token(slot)?;
        let certs = s.session(slot)?.certificates()?.into_iter().filter(|c| !c.1.ca()).map(|(id, c)| CardCert { id: hex(&id), info: info(&c) }).collect();
        Ok(Card { library: library.into(), slot, label, certs, pinpad: f & PINPAD != 0, pin: if f & LOCKED != 0 { "locked" } else if f & LAST != 0 { "last" } else if f & LOW != 0 { "low" } else { "ok" } })
    })().map_err(|e| if let Ariza::Kod(c) = e { eprintln!("Kart okunamadı: PKCS#11 0x{c:x}") }).ok()).collect())
}
/// Karttaki anahtarla `run` boyunca imza atılmasını sağlar. PIN en çok bir kez denenir.
pub fn with_key<T>(s: &Surucu, slot: u32, cert_id: &str, pin: &str, run: impl FnOnce(&Imzaci) -> R<T>) -> R<T> {
    let slot = slot as Ul;
    let (_, f) = s.token(slot).map_err(explain)?;
    if f & LOCKED != 0 { return Err(explain(Ariza::Kod(0xa4))) }
    let pin = (f & PINPAD == 0).then_some(pin);
    let o = s.session(slot).map_err(explain)?;
    let certs = o.certificates().map_err(explain)?;
    let Some((id, own)) = certs.iter().find(|(id, c)| hex(id) == cert_id && !c.ca()).cloned() else { return say("Seçilen sertifika kartta bulunamadı. Kart değişmiş olabilir.") };
    o.login(1, pin).map_err(explain)?;
    let Some(&key) = o.find(&[(CLASS, &PRIVATE.to_ne_bytes()), (ID, &id)]).map_err(explain)?.first() else { return say("Bu sertifikanın özel anahtarı kartta yok.") };
    let again = o.attribute(key, ALWAYS_AUTH).is_ok_and(|b| b.first() == Some(&1));
    let rsa = own.key.as_ref().is_some_and(|k| k.is_rsa());
    let sign = |data: &[u8]| -> R<Vec<u8>> {
        let d = sha256(data);
        let relogin = || if again { o.login(2, pin) } else { Ok(()) };
        let r = if rsa { o.sign(key, 1, &digest_info(Ozet::Sha256, &d), &relogin) }
            // ECDSA sonucu (r||s), CMS'in beklediği DER biçimine çevrilir.
            else { o.sign(key, 0x1041, &d, &relogin).map(|b| { let (r, s) = b.split_at(b.len() / 2); seq(&[&uint(r), &uint(s)]) }) };
        r.map_err(explain)
    };
    run(&Imzaci { cert: own, pool: certs.iter().map(|c| c.1.clone()).collect(), sign: Box::new(sign) })
}
impl From<Hata> for Ariza { fn from(h: Hata) -> Ariza { Ariza::Biz(h) } }
