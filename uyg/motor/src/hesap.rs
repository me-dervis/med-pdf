//! Formdaki hesaplama betiklerinin yalnızca bilinen kalıpları okunur: AFSimple_Calculate, dört işlem ve alan değerleri. Betik hiçbir zaman çalıştırılmaz.
use std::collections::HashMap;
use std::rc::Rc;

type Get<'a> = &'a dyn Fn(&str) -> String;
type Node = Rc<dyn Fn(Get) -> f64>;
pub struct Calc { pub names: Vec<String>, node: Node }
impl Calc { pub fn run(&self, get: Get) -> f64 { (self.node)(get) } }

/// Yazılan değeri sayıya çevirir: 1.234,56 ile 1,234.56 aynı sayılır.
pub fn to_number(s: &str) -> f64 {
    let t: String = s.chars().filter(|c| c.is_ascii_digit() || ".,()-".contains(*c)).collect();
    let negative = t.len() > 1 && t.starts_with('(') && t.ends_with(')') || t.starts_with('-');
    let mut t = t.replace(['(', ')', '-'], "");
    match (t.rfind('.'), t.rfind(',')) {
        (Some(d), Some(c)) => t = if d > c { t.replace(',', "") } else { t.replace('.', "").replacen(',', ".", 1) },
        (None, Some(_)) => t = if t.matches(',').count() > 1 { t.replace(',', "") } else { t.replace(',', ".") },
        _ => if t.matches('.').count() > 1 { t = t.replace('.', "") }
    }
    let n: f64 = if t.is_empty() { 0.0 } else { t.parse().unwrap_or(0.0) };
    if !n.is_finite() { 0.0 } else if negative { -n } else { n }
}
fn round(x: f64) -> f64 { (x + 0.5).floor() }
fn tidy(n: f64) -> f64 { if n.is_finite() { round(n * 1e8) / 1e8 } else { 0.0 } }

/// Açıklamaları atar: BVCALC bloğu, /* */ ve satır başındaki //.
fn bare(s: &str) -> String {
    let mut t = s.to_string();
    while let Some(a) = t.find("BVCALC").and_then(|k| t[..k].rfind("/*").filter(|a| t[a + 2..k].trim_start_matches('*').trim().is_empty())) {
        let Some(e) = t[a..].find("EVCALC").and_then(|e| t[a + e..].find("*/").map(|z| a + e + z + 2)) else { break };
        t.replace_range(a..e, "");
    }
    while let Some(a) = t.find("/*") { let Some(e) = t[a..].find("*/") else { break }; t.replace_range(a..a + e + 2, "") }
    t.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n").trim().to_string()
}
#[derive(Clone, PartialEq, Debug)]
enum T { Str(String), Num(f64), Id(String), Op(char) }
fn lex(js: &str) -> Option<Vec<T>> {
    let c: Vec<char> = js.chars().collect();
    let (mut i, mut out) = (0, vec![]);
    while i < c.len() {
        let q = c[i];
        if q.is_whitespace() { i += 1; continue }
        if q == '"' || q == '\'' {
            let mut s = String::new();
            i += 1;
            loop { match *c.get(i)? { x if x == q => break, '\\' => { s.push(*c.get(i + 1)?); i += 2 } x => { s.push(x); i += 1 } } }
            i += 1;
            out.push(T::Str(s));
        } else if q.is_ascii_digit() || (q == '.' && c.get(i + 1).is_some_and(char::is_ascii_digit)) {
            let a = i;
            while c.get(i).is_some_and(char::is_ascii_digit) { i += 1 }
            if c.get(i) == Some(&'.') && c.get(i + 1).is_some_and(char::is_ascii_digit) { i += 1; while c.get(i).is_some_and(char::is_ascii_digit) { i += 1 } }
            out.push(T::Num(c[a..i].iter().collect::<String>().parse().ok()?));
        } else if q.is_ascii_alphabetic() || q == '_' || q == '$' {
            let a = i;
            while c.get(i).is_some_and(|x| x.is_ascii_alphanumeric() || *x == '_' || *x == '$') { i += 1 }
            out.push(T::Id(c[a..i].iter().collect()));
        } else if "-+*/().,;=[]".contains(q) { out.push(T::Op(q)); i += 1 } else { return None }
        if out.len() > 2000 { return None }
    }
    Some(out)
}
struct Parser { t: Vec<T>, i: usize, deep: usize, names: Vec<String>, vars: HashMap<String, Node> }
impl Parser {
    fn op(&mut self, c: char) -> bool { let y = self.t.get(self.i) == Some(&T::Op(c)); self.i += y as usize; y }
    fn need(&mut self, c: char) -> Option<()> { self.op(c).then_some(()) }
    fn id(&mut self) -> Option<String> { match self.t.get(self.i)? { T::Id(s) => { self.i += 1; Some(s.clone()) } _ => None } }
    fn sum(&mut self) -> Option<Node> {
        let mut a = self.product()?;
        loop {
            let plus = self.op('+');
            if !plus && !self.op('-') { return Some(a) }
            let (x, y) = (a, self.product()?);
            a = if plus { Rc::new(move |g| x(g) + y(g)) } else { Rc::new(move |g| x(g) - y(g)) };
        }
    }
    fn product(&mut self) -> Option<Node> {
        let mut a = self.unary()?;
        loop {
            let times = self.op('*');
            if !times && !self.op('/') { return Some(a) }
            let (x, y) = (a, self.unary()?);
            a = if times { Rc::new(move |g| x(g) * y(g)) } else { Rc::new(move |g| { let d = y(g); if d != 0.0 { x(g) / d } else { 0.0 } }) };
        }
    }
    fn paren(&mut self) -> Option<Node> { self.need('(')?; let a = self.sum()?; self.need(')')?; Some(a) }
    fn unary(&mut self) -> Option<Node> { self.deep += 1; if self.deep > 200 { return None } let r = self.atom(); self.deep -= 1; r }
    fn atom(&mut self) -> Option<Node> {
        if self.op('-') { let a = self.unary()?; return Some(Rc::new(move |g| -a(g))) }
        if self.op('+') { return self.unary() }
        if self.t.get(self.i) == Some(&T::Op('(')) { return self.paren() }
        if let Some(T::Num(n)) = self.t.get(self.i) { let n = *n; self.i += 1; return Some(Rc::new(move |_| n)) }
        match self.id()?.as_str() {
            "this" => { self.need('.')?; if self.id()? != "getField" { return None } self.field() }
            "getField" => self.field(),
            "Number" | "parseFloat" | "AFMakeNumber" => self.paren(),
            "Math" => { self.need('.')?; let f: fn(f64) -> f64 = match self.id()?.as_str() { "round" => round, "floor" => f64::floor, "ceil" => f64::ceil, "abs" => f64::abs, _ => return None }; let a = self.paren()?; Some(Rc::new(move |g| f(a(g)))) }
            v => self.vars.get(v).cloned()
        }
    }
    fn field(&mut self) -> Option<Node> {
        self.need('(')?;
        let T::Str(name) = self.t.get(self.i)?.clone() else { return None };
        self.i += 1;
        self.need(')')?; self.need('.')?;
        if !matches!(self.id()?.as_str(), "value" | "valueAsString") { return None }
        if !self.names.contains(&name) { self.names.push(name.clone()) }
        Some(Rc::new(move |g| to_number(&g(&name))))
    }
}
fn simple(t: &[T]) -> Option<Calc> {
    let op = |t: &T, c| *t == T::Op(c);
    let t = if t.last().is_some_and(|x| op(x, ';')) { &t[..t.len() - 1] } else { t };
    let [T::Id(f), a, T::Str(how), b, list @ .., z] = t else { return None };
    if f != "AFSimple_Calculate" || !op(a, '(') || !op(b, ',') || !op(z, ')') { return None }
    let inner = match list { [T::Id(n), T::Id(k), a, l @ .., z] if n == "new" && k == "Array" && op(a, '(') && op(z, ')') => l, [a, l @ .., z] if op(a, '[') && op(z, ']') => l, [T::Str(_)] => list, _ => return None };
    let names: Vec<String> = if let ([T::Str(s)], 1) = (inner, list.len()) { s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect() } else { inner.iter().filter_map(|x| if let T::Str(s) = x { Some(s.clone()) } else { None }).collect() };
    if names.is_empty() { return None }
    let run: fn(&[f64]) -> f64 = match how.as_str() { "SUM" => |v| tidy(v.iter().sum()), "PRD" => |v| tidy(v.iter().product()), "AVG" => |v| tidy(v.iter().sum::<f64>() / v.len() as f64), "MIN" => |v| v.iter().copied().fold(f64::INFINITY, f64::min), "MAX" => |v| v.iter().copied().fold(f64::NEG_INFINITY, f64::max), _ => return None };
    let l = names.clone();
    Some(Calc { names, node: Rc::new(move |g| run(&l.iter().map(|n| to_number(&g(n))).collect::<Vec<_>>())) })
}
pub fn parse_calc(script: &str) -> Option<Calc> {
    let t = lex(&bare(script))?;
    if t.is_empty() { return None }
    if let Some(c) = simple(&t) { return Some(c) }
    let mut p = Parser { t, i: 0, deep: 0, names: vec![], vars: HashMap::new() };
    let mut result = None;
    while p.i < p.t.len() {
        if p.op(';') { continue }
        let first = p.id()?;
        if first == "event" { p.need('.')?; if p.id()? != "value" { return None } p.need('=')?; result = Some(p.sum()?) }
        else { let name = if matches!(first.as_str(), "var" | "let" | "const") { p.id()? } else { first }; p.need('=')?; let v = p.sum()?; p.vars.insert(name, v); }
        if p.i < p.t.len() && !p.op(';') && !matches!(&p.t[p.i], T::Id(s) if matches!(s.as_str(), "var" | "let" | "const" | "event")) { return None }
    }
    let r = result?;
    Some(Calc { names: p.names, node: Rc::new(move |g| tidy(r(g))) })
}

/// AFNumber_Format ve AFPercent_Format betiğine göre görünecek yazı; kalıp bilinmiyorsa boş.
pub fn format_number(value: f64, script: &str) -> Option<String> {
    let s = script.trim_start();
    let percent = s.starts_with("AFPercent_Format");
    if !percent && !s.starts_with("AFNumber_Format") { return None }
    // Birimdeki \u20ba gibi yazımlar önce harfe çevrilir.
    let mut plain = String::new();
    let mut rest = s;
    while let Some(k) = rest.find("\\u") { plain += &rest[..k]; match rest.get(k + 2..k + 6).and_then(|h| u32::from_str_radix(h, 16).ok()).and_then(char::from_u32) { Some(c) => { plain.push(c); rest = &rest[k + 6..] } None => { plain += "\\u"; rest = &rest[k + 2..] } } }
    plain += rest;
    let t = lex(plain.split_inclusive(')').next()?)?;
    let num = |k: usize| if let Some(T::Num(n)) = t.get(k) { Some(*n as usize) } else { None };
    let (digits, style) = (num(2)?, num(4)?);
    if percent { return Some(format!("{}%", group(value * 100.0, digits, style))) }
    let (Some(T::Str(unit)), Some(T::Id(front))) = (t.get(10), t.get(12)) else { return None };
    let n = group(value.abs(), digits, style);
    Some(format!("{}{}", if value < 0.0 { "-" } else { "" }, if front == "true" { format!("{unit}{n}") } else { format!("{n}{unit}") }))
}
fn group(v: f64, digits: usize, style: usize) -> String {
    let digits = digits.min(10);
    // Tam ortadaki değer JS'teki gibi yukarı yuvarlanır (2,5 → 3); Rust çifte yuvarlar.
    let exact = format!("{:.60}", v.abs());
    let tail = &exact[exact.find('.').unwrap() + 1 + digits..];
    let half = tail.starts_with('5') && tail[1..].bytes().all(|c| c == b'0');
    let s = format!("{:.*}", digits, if half { v.abs() + 0.1 / 10f64.powi(digits as i32) } else { v.abs() });
    let (whole, part) = s.split_once('.').unwrap_or((&s, ""));
    let (thousand, point) = [(",", "."), ("", "."), (".", ","), ("", ","), ("'", ".")].get(style).copied().unwrap_or(("", "."));
    let mut o = String::from(if v < 0.0 { "-" } else { "" });
    for (i, c) in whole.chars().enumerate() { if i > 0 && (whole.len() - i) % 3 == 0 { o += thousand } o.push(c) }
    if !part.is_empty() { o += point; o += part }
    o
}
#[cfg(test)]
mod tests {
    use super::*;
    fn run(js: &str) -> Option<f64> { parse_calc(js).map(|c| c.run(&|n| match n { "a" => "1.234,50".into(), "b" => "2".into(), _ => String::new() })) }
    #[test] fn numbers_in_both_styles() { for (s, n) in [("1.234,56", 1234.56), ("1,234.56", 1234.56), ("(12)", -12.0), ("1.234.567", 1234567.0), ("₺ 5,5", 5.5), ("", 0.0)] { assert_eq!(to_number(s), n, "{s}") } }
    #[test] fn known_scripts_are_computed() {
        assert_eq!(run(r#"AFSimple_Calculate("SUM", new Array ("a", "b"));"#), Some(1236.5));
        assert_eq!(run(r#"AFSimple_Calculate("AVG", ["a","b"])"#), Some(618.25));
        assert_eq!(run(r#"AFSimple_Calculate("PRD", "a, b")"#), Some(2469.0));
        assert_eq!(run("/** BVCALC a*b EVCALC **/ event.value=(AFMakeNumber(getField(\"a\").value))*(AFMakeNumber(getField(\"b\").value))"), Some(2469.0));
        assert_eq!(run("var x = this.getField('a').value; event.value = Math.round(x / 2) - 1;"), Some(616.0));
    }
    #[test] fn unknown_scripts_are_refused() { for s in ["", "app.alert('x')", "event.value = eval('1')", "while(1){}", "event.value = y"] { assert!(run(s).is_none(), "{s}") } }
    #[test] fn values_are_shown_in_the_forms_style() {
        assert_eq!(format_number(1234567.5, r#"AFNumber_Format(2, 2, 0, 0, " \u20ba", false);"#).as_deref(), Some("1.234.567,50 ₺"));
        assert_eq!(format_number(-0.5, r#"AFNumber_Format(1, 0, 0, 0, "$", true)"#).as_deref(), Some("-$0.5"));
        assert_eq!(format_number(0.25, "AFPercent_Format(0, 2)").as_deref(), Some("25%"));
        assert_eq!(format_number(2.5, "AFPercent_Format(0, 2)").as_deref(), Some("250%"));
        assert_eq!(group(2.5, 0, 1), "3");
        assert_eq!(group(1.005, 2, 1), "1.00");
    }
}
