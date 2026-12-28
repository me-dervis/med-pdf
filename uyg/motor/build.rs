//! Yazı tanıma hattının C++ parçalarını (`pas/*.cc`) ve kitaplıklarını motora bağlar. `yerel/derle.sh` nesneleri `ara/` içinde hazırlar.
use std::path::PathBuf;
fn main() {
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    let from = |k: &str, d: PathBuf| { println!("cargo:rerun-if-env-changed={k}"); std::env::var_os(k).map_or(d, PathBuf::from) };
    let objects = from("MEDPDF_ARA", root.join("ara"));
    let libs = from("MEDPDF_KITAPLIK", root.join("ara/kitaplik"));
    for f in ["tess.o", "ag.o", "lr.o"].map(|f| objects.join(f)).into_iter().chain(["libtesseract.a", "libleptonica.a"].map(|f| libs.join(f))) {
        println!("cargo:rerun-if-changed={}", f.display());
        println!("cargo:rustc-link-arg={}", f.display());
    }
    // Tesseract, C++ kitaplığını ister.
    println!("cargo:rustc-link-arg=-lc++");
    if std::env::var("CARGO_CFG_WINDOWS").is_ok() { println!("cargo:rustc-link-arg=-lws2_32") }
}
