//! Bağlayıcı kapısı: cargo'nun derleme ve bağlama isteğini zig'e iletir. Adı `ar` içeriyorsa arşivleyici, `windres` ise kaynak derleyicisidir.
use std::process::{Command, exit};

/// zig'in tanımadığı ya da kendisinin eklediği seçenekleri ayıklar, adları çevirir.
fn suz(a: String) -> Option<String> {
    const AT: [&str; 9] = ["-nolibc", "--unwindlib=libunwind", "-static-libgcc", "-lmsvcrt", "-lmingw32", "-lmingwex", "-Wl,--dynamicbase", "-Wl,--high-entropy-va", "-Wl,--no-insert-timestamp"];
    if a.starts_with("--target=") || AT.contains(&a.as_str()) || a.starts_with("-Wl,--disable-auto-image-base") { return None }
    if a.ends_with(".def") { return Some(a.trim_start_matches("-Wl,").into()) }
    Some(match a.as_str() { "-lgcc_eh" | "-lgcc_s" => "-lunwind".into(), "-lsynchronization" => "-lapi-ms-win-core-synch-l1-2-0".into(), _ => a })
}

/// rustc uzun komutları `@dosya` ile verir: satır başına bir seçenek, `\` kaçışlı.
fn dosyadan(p: &str) -> Vec<String> {
    let mut out = vec![];
    for l in std::fs::read_to_string(p).expect("seçenek dosyası").lines() {
        let mut s = String::new(); let mut c = l.chars();
        while let Some(x) = c.next() { if x == '\\' { s.extend(c.next()) } else { s.push(x) } }
        if !s.is_empty() { out.push(s) }
    }
    out
}

fn main() {
    let me = std::env::current_exe().unwrap();
    let name = me.file_stem().unwrap().to_string_lossy().to_lowercase();
    let mut c = Command::new(std::env::var("ZIG").expect("ZIG"));
    let args: Vec<String> = std::env::args().skip(1).collect();
    if name.contains("windres") {
        // windres'in seçenekleri zig'in kaynak derleyicisine çevrilir.
        let (mut gir, mut cik, mut ek) = (String::new(), String::new(), vec![]);
        let mut it = args.iter().flat_map(|a| match a.split_once('=') { Some((k, v)) if k.starts_with("--") => vec![k.to_string(), v.to_string()], _ => vec![a.clone()] });
        while let Some(a) = it.next() {
            match a.as_str() {
                "--input" | "-i" => gir = it.next().unwrap_or_default(), "--output" | "-o" => cik = it.next().unwrap_or_default(),
                "--include-dir" | "-I" => ek.extend(["/i".into(), it.next().unwrap_or_default()]), "--define" | "-D" => ek.extend(["/d".into(), it.next().unwrap_or_default()]),
                "--output-format" | "--input-format" | "-O" | "-J" | "--target" | "-F" | "-c" | "--codepage" => { it.next(); }
                x if x.starts_with("-I") && x.len() > 2 => ek.extend(["/i".into(), x[2..].into()]),
                x if x.starts_with("-D") && x.len() > 2 => ek.extend(["/d".into(), x[2..].into()]),
                x if !x.starts_with('-') => if gir.is_empty() { gir = x.into() } else { cik = x.into() },
                _ => {}
            }
        }
        c.args(["rc", "/:auto-includes", "gnu", "/:output-format", "coff", "/:target", "x64", "/c", "65001"]).args(ek).args(["/fo", &cik, "--", &gir]);
    }
    else if name.contains("ar") { c.arg("ar").args(args); }
    else {
        c.arg(if name.contains("++") { "c++" } else { "cc" }).arg("--target=x86_64-windows-gnu");
        // Rust'ın hata yakalaması zig'in libunwind'ini ister; yalnızca bağlarken eklenir.
        let link = !args.iter().any(|a| a == "-c" || a == "-E" || a == "-S" || a == "--version");
        for a in args {
            if let Some(p) = a.strip_prefix('@') {
                let list: Vec<String> = dosyadan(p).into_iter().filter_map(suz).collect();
                let yerler: Vec<String> = list.windows(2).filter(|w| w[0] == "-L").map(|w| w[1].clone()).chain(list.iter().filter_map(|a| a.strip_prefix("-L").filter(|x| !x.is_empty()).map(String::from))).collect();
                // zig `-lX` için yalnızca X.dll arar; yanında hazır X.lib varsa o verilir (WebView2Loader).
                let bul = |a: String| a.strip_prefix("-l").and_then(|n| yerler.iter().map(|y| format!("{y}/{n}.lib")).find(|f| std::path::Path::new(f).is_file())).unwrap_or(a);
                let t: String = list.into_iter().map(bul).map(|s| s.replace('\\', "/").replace(' ', "\\ ") + "\n").collect();
                let yeni = format!("{p}.zig"); std::fs::write(&yeni, t).expect("seçenek dosyası"); c.arg(format!("@{yeni}"));
            } else if let Some(a) = suz(a) { c.arg(a); }
        }
        if link { c.arg("-lunwind"); }
    }
    exit(c.status().expect("zig").code().unwrap_or(1));
}
