//! Sayfa görüntüsünü kayıpsız küçültür: çoğu sayfa düz beyazdır ve ham hâli ekrana taşınırken bekletir.
/// Her bölüm bir u32 ile başlar: alt biti 1 ise üstü tekrar sayısıdır ve tek nokta izler, 0 ise üstü kadar nokta izler. Açan: `kopru.js`.
/// Belirgin küçülme yoksa boş döner.
pub fn pack(px: &[u8]) -> Option<Vec<u8>> {
    let (p, rest) = px.as_chunks::<4>();
    if !rest.is_empty() || p.len() >= 1 << 31 { return None }
    let limit = px.len() / 4 * 3;
    let mut out = Vec::with_capacity(px.len() / 8);
    let raw = |out: &mut Vec<u8>, l: &[[u8; 4]]| if !l.is_empty() { out.extend((l.len() as u32 * 2).to_le_bytes()); out.extend(l.as_flattened()) };
    let (mut i, mut from) = (0, 0);
    while i < p.len() {
        let c = p[i];
        let n = p[i..].iter().take_while(|x| **x == c).count();
        if n >= 6 {
            raw(&mut out, &p[from..i]);
            out.extend((n as u32 * 2 + 1).to_le_bytes());
            out.extend(c);
            from = i + n;
        }
        i += n;
        if out.len() + (i - from) * 4 > limit { return None }
    }
    raw(&mut out, &p[from..]);
    (out.len() < limit).then_some(out)
}
#[cfg(test)]
mod tests {
    use super::pack;
    fn open(b: &[u8]) -> Vec<u8> {
        let w = b.as_chunks::<4>().0;
        let (mut out, mut i) = (vec![], 0);
        while i < w.len() {
            let h = u32::from_le_bytes(w[i]);
            let n = (h >> 1) as usize;
            if h & 1 == 1 { out.extend(w[i + 1].repeat(n)); i += 2 } else { out.extend(w[i + 1..i + 1 + n].as_flattened()); i += 1 + n }
        }
        out
    }
    #[test]
    fn page_comes_back_the_same() {
        let mut px = vec![255u8; 4 * 5000];
        for i in (400..900).chain(4996..5000) { px[i * 4 + i % 3] = i as u8 }
        let b = pack(&px).unwrap();
        assert!(b.len() < px.len() / 2 && open(&b) == px);
        let blank = [7u8; 4 * 100];
        assert_eq!((pack(&blank).unwrap().len(), open(&pack(&blank).unwrap())), (8, blank.to_vec()));
        // Fotoğraf gibi her noktası ayrı görüntü ham gider.
        assert!(pack(&(0..40_000u32).flat_map(|i| i.to_le_bytes()).collect::<Vec<_>>()).is_none() && pack(&[]).is_none());
    }
}
