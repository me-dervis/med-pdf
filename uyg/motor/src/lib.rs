//! MED-PDF belge motoru.
pub mod agac;
pub mod aile;
pub mod akis;
pub mod aktar;
pub mod alan;
pub mod altkume;
pub mod ara;
pub mod belge;
pub mod cizgi;
pub mod cizim;
pub mod duzen;
pub mod ek;
pub mod fdf;
pub mod form;
pub mod gizli;
pub mod hesap;
pub mod icerik;
pub mod isler;
pub mod it;
pub mod karart;
pub mod karsi;
pub mod katman;
pub mod klasor;
pub mod kutu;
pub mod not;
pub mod olcut;
pub mod onar;
pub mod oturum;
pub mod pdfium;
pub mod sekil;
pub mod sira;
pub mod surec;
pub mod tara;
pub mod tarama;
pub mod tel;
pub mod ustveri; pub mod topla;
pub mod word;
pub mod yaz; pub mod yon;
#[path = "../../../pas/src/resim.rs"]
pub mod resim;
pub mod ag_istek;
pub mod cms;
pub mod der;
pub mod dogrula;
pub mod imza;
pub mod imzala;
pub mod iptal;
pub mod kart;
pub mod oku;
pub mod p12;
pub mod revizyon;
pub mod sertifika;
/// Yazı tanıma hattı.
#[cfg(target_arch = "x86_64")]
#[path = "../../../pas/src/ag.rs"]
mod ag;
/// Bu işlemcide ağı Tesseract'ın kendisi hesaplar.
#[cfg(not(target_arch = "x86_64"))]
mod ag {
    use std::ffi::c_void;
    #[unsafe(no_mangle)]
    extern "C" fn ag_yap(_: *const c_void, _: *const f32, _: *const f32, _: bool) -> *const c_void { std::ptr::null() }
    #[unsafe(no_mangle)]
    extern "C" fn ag_calis(_: *const c_void, _: *const i8, _: i32, _: i32, _: u32, _: *mut f32) {}
}
#[path = "../../../pas/src/formul.rs"]
mod formul;
#[path = "../../../pas/src/yerlesik.rs"]
mod yerlesik;
#[path = "../../../pas/src/okur.rs"]
mod okur;
#[path = "../../../pas/src/yazi.rs"]
mod yazi;
#[path = "../../../pas/src/oturum.rs"]
mod okuma;
