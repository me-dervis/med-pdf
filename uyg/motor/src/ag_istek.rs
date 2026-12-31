//! Sertifika kurumlarına ve zaman damgası sunucularına yapılan istekler. Belge hiçbir zaman gönderilmez.
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig};
#[path = "../../cekirdek/src/vekil.rs"]
mod vekil;
/// Linux dışında sistemin kendi güvenli bağlantısı kullanılır.
#[cfg(not(target_os = "linux"))]
const TLS: ureq::tls::TlsProvider = ureq::tls::TlsProvider::NativeTls;
#[cfg(target_os = "linux")]
const TLS: ureq::tls::TlsProvider = ureq::tls::TlsProvider::Rustls;

pub fn fetch(url: &str, limit: u64, wait: u64, body: Option<(&str, &[u8])>) -> Option<Vec<u8>> {
    let low = url.to_ascii_lowercase();
    if !low.starts_with("http://") && !low.starts_with("https://") { return None }
    let tls = TlsConfig::builder().provider(TLS).root_certs(RootCerts::PlatformVerifier).build();
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(wait))).tls_config(tls).proxy(vekil::for_url(url)).build().into();
    let r = match body { Some((kind, b)) => agent.post(url).header("content-type", kind).send(b), None => agent.get(url).call() };
    r.ok()?.body_mut().with_config().limit(limit).read_to_vec().ok()
}
