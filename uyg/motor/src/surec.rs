//! Belge süreci: her açık PDF için bir tane çalışır. Çökerse yalnızca o belge yeniden yüklenir.
//! İletiler standart girdi ve çıktıdan akar: [JSON boyu u32][ek sayısı u32][ek boyları u64...][JSON][ekler]. Dosya ve görüntü baytları ektir; JSON'da `{"$b": sıra}` diye durur.
use crate::oturum::{LIMIT, Oturum};
use crate::pdfium;
use crate::tel;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufReader, Read, Write};
use std::path::Path;
use std::sync::Arc;

/// Çıkış kodları: beklenmeyen hata ve belleğin yetmemesi.
pub const EXIT_BROKEN: i32 = 70;
pub const EXIT_MEMORY: i32 = 71;
#[derive(Deserialize)]
struct Request { id: u64, op: String, #[serde(default)] args: Vec<Value> }

fn number<const N: usize>(r: &mut impl Read) -> io::Result<u64> { let mut b = [0; 8]; r.read_exact(&mut b[..N])?; Ok(u64::from_le_bytes(b)) }
fn block(r: &mut impl Read, n: u64) -> io::Result<Vec<u8>> { let mut v = Vec::with_capacity(n as usize); if r.take(n).read_to_end(&mut v)? as u64 == n { Ok(v) } else { Err(io::ErrorKind::UnexpectedEof.into()) } }
pub fn read(r: &mut impl Read) -> io::Result<(Vec<u8>, Vec<Vec<u8>>)> {
    let (n, k) = (number::<4>(r)?, number::<4>(r)?);
    let sizes = (0..k).map(|_| number::<8>(r)).collect::<io::Result<Vec<_>>>()?;
    let head = block(r, n)?;
    Ok((head, sizes.into_iter().map(|s| block(r, s)).collect::<io::Result<_>>()?))
}
pub fn write(w: &mut impl Write, head: &[u8], parts: &[Arc<Vec<u8>>]) -> io::Result<()> {
    w.write_all(&(head.len() as u32).to_le_bytes())?;
    w.write_all(&(parts.len() as u32).to_le_bytes())?;
    for p in parts { w.write_all(&(p.len() as u64).to_le_bytes())? }
    w.write_all(head)?;
    for p in parts { w.write_all(p)? }
    w.flush()
}
/// `limit`: belgenin yenilendiği bellek sınırı.
pub fn run(lib: &Path, limit: Option<usize>) -> i32 {
    // Bellek durumu artık güvenilir değildir, temiz bir süreçle devam edilir. İleti belgeden parça taşıyabileceği için yalnızca yer yazılır.
    std::panic::set_hook(Box::new(|i| { eprintln!("motor: {}", i.location().map_or_else(String::new, |l| format!("{}:{}", l.file(), l.line()))); std::process::exit(EXIT_BROKEN) }));
    let m = match pdfium::open(lib) { Ok(m) => m, Err(e) => { eprintln!("{e}"); return EXIT_BROKEN } };
    let mut o = Oturum::new(m, limit.unwrap_or(LIMIT));
    let (mut input, mut output) = (BufReader::with_capacity(1 << 16, io::stdin().lock()), io::stdout().lock());
    while let Ok((head, parts)) = read(&mut input) {
        let Ok(q) = serde_json::from_slice::<Request>(&head) else { return EXIT_BROKEN };
        let (r, parts) = tel::with_parts(parts, || match o.handle(&q.op, q.args) { Ok(v) => json!({ "id": q.id, "result": v }), Err(e) => json!({ "id": q.id, "error": e }) });
        if write(&mut output, r.to_string().as_bytes(), &parts).is_err() { break }
    }
    0
}
/// İş süreci: `{ op, args }` alır; `{ progress }`, `{ reply }` ve sonunda `{ result }` ya da `{ error }` yollar.
pub fn jobs(lib: &Path) -> i32 {
    std::panic::set_hook(Box::new(|i| { eprintln!("iş: {}", i.location().map_or_else(String::new, |l| format!("{}:{}", l.file(), l.line()))); /* Okuma iş parçacığındaki hata yalnızca o sayfayı düşürür. */ if std::thread::current().name() == Some("main") { std::process::exit(EXIT_BROKEN) } }));
    let _ = crate::tarama::LIB.set(lib.into());
    let m = match pdfium::open(lib) { Ok(m) => m, Err(e) => { eprintln!("{e}"); return EXIT_BROKEN } };
    let mut input = BufReader::with_capacity(1 << 16, io::stdin().lock());
    #[derive(Deserialize)]
    struct Job { op: String, #[serde(default)] args: Vec<Value> }
    // Alıcı gittiyse işin anlamı kalmaz.
    let send = |v: Value, parts: Vec<Arc<Vec<u8>>>| if write(&mut io::stdout().lock(), v.to_string().as_bytes(), &parts).is_err() { std::process::exit(0) };
    let env = crate::isler::Env { m, send: &send };
    while let Ok((head, parts)) = read(&mut input) {
        let Ok(q) = serde_json::from_slice::<Job>(&head) else { return EXIT_BROKEN };
        let (r, parts) = tel::with_parts(parts, || match crate::isler::run(&env, &q.op, q.args) { Ok(v) => json!({ "result": v }), Err(e) => json!({ "error": if e.is_empty() { "İşlem tamamlanamadı.".into() } else { e } }) });
        send(r, parts);
    }
    0
}
/// İmza süreci: tek istek alır, yanıtlar ve kapanır.
pub fn sign() -> i32 {
    // Gelen veri parola taşıyabilir; yalnızca hatanın yeri yazılır.
    std::panic::set_hook(Box::new(|i| { eprintln!("imza: {}", i.location().map_or_else(String::new, |l| format!("{}:{}", l.file(), l.line()))); if std::thread::current().name() == Some("main") { std::process::exit(EXIT_BROKEN) } }));
    #[derive(Deserialize)]
    struct Job { op: String, #[serde(default)] args: Vec<Value> }
    let Ok((head, parts)) = read(&mut io::stdin().lock()) else { return 0 };
    let head = zeroize::Zeroizing::new(head);
    let Ok(q) = serde_json::from_slice::<Job>(&head) else { return EXIT_BROKEN };
    let (r, parts) = tel::with_parts(parts, || match crate::imza::run(&q.op, q.args) {
        Ok(v) => json!({ "result": v }),
        Err(crate::sertifika::Hata::Say(e)) => json!({ "error": e }),
        Err(crate::sertifika::Hata::Ic(e)) => { eprintln!("imza: {e}"); json!({ "error": "İmza işlemi tamamlanamadı." }) }
    });
    let _ = write(&mut io::stdout().lock(), r.to_string().as_bytes(), &parts);
    0
}
