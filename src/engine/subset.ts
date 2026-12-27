/** Bilgisayardaki bir yazı tipinden yalnızca kullanılan harfleri taşıyan küçük bir yazı tipi çıkarır (TrueType). */
interface Table { at: number; size: number }

const tag = (b: Buffer, at: number): string => b.toString('latin1', at, at + 4)
export function tables(b: Buffer): Map<string, Table> | null {
  // Mac'in yazdığı tiplerin başında sürüm yerine "true" yazar.
  if (b.length < 12 || (b.readUInt32BE(0) !== 0x00010000 && tag(b, 0) !== 'true')) return null
  const n = b.readUInt16BE(4)
  const map = new Map<string, Table>()
  for (let i = 0; i < n; i++) { const p = 12 + i * 16; const t = { at: b.readUInt32BE(p + 8), size: b.readUInt32BE(p + 12) }; if (t.at + t.size > b.length) return null; map.set(tag(b, p), t) }
  return ['glyf', 'loca', 'head', 'hhea', 'hmtx', 'maxp', 'cmap'].every((k) => map.has(k)) ? map : null
}
/** Yazı tipinin sahibi belgeye gömülmesini yasaklamış mı? */
export function embeddable(b: Buffer): boolean {
  const o = tables(b)?.get('OS/2')
  return !o || (b.readUInt16BE(o.at + 8) & 0x000f) !== 2
}
/** Harfin yazı tipindeki şekil numarası; yoksa 0. */
export function glyphs(b: Buffer): (c: number) => number {
  const t = tables(b)!.get('cmap')!
  const n = b.readUInt16BE(t.at + 2)
  let best = 0; let rank = 0
  for (let i = 0; i < n; i++) {
    const p = t.at + 4 + i * 8
    const [plat, enc, at] = [b.readUInt16BE(p), b.readUInt16BE(p + 2), t.at + b.readUInt32BE(p + 4)]
    const f = b.readUInt16BE(at)
    const r = f === 12 && (plat === 3 || plat === 0) ? 3 : f === 4 && plat === 3 && enc === 1 ? 2 : f === 4 && plat === 0 ? 1 : 0
    if (r > rank) { rank = r; best = at }
  }
  if (!best) return () => 0
  if (b.readUInt16BE(best) === 12) {
    const g = b.readUInt32BE(best + 12)
    return (c) => {
      for (let lo = 0, hi = g - 1; lo <= hi;) { const m = (lo + hi) >> 1; const p = best + 16 + m * 12; if (c < b.readUInt32BE(p)) hi = m - 1; else if (c > b.readUInt32BE(p + 4)) lo = m + 1; else return b.readUInt32BE(p + 8) + c - b.readUInt32BE(p) }
      return 0
    }
  }
  const seg = b.readUInt16BE(best + 6) / 2
  return (c) => {
    if (c > 0xffff) return 0
    for (let i = 0; i < seg; i++) {
      if (c > b.readUInt16BE(best + 14 + i * 2)) continue
      const from = b.readUInt16BE(best + 16 + seg * 2 + i * 2)
      if (c < from) return 0
      const delta = b.readUInt16BE(best + 16 + seg * 4 + i * 2)
      const spot = best + 16 + seg * 6 + i * 2
      const range = b.readUInt16BE(spot)
      if (!range) return (c + delta) & 0xffff
      const g = b.readUInt16BE(spot + range + (c - from) * 2)
      return g ? (g + delta) & 0xffff : 0
    }
    return 0
  }
}

/** Mac'in gömdüğü tipte bulunmayan, ekranın ise beklediği ölçü tablosu. */
function os2(b: Buffer, all: Map<string, Table>): Buffer {
  const o = Buffer.alloc(78)
  const h = all.get('hhea')!.at
  const [up, down] = [b.readInt16BE(h + 4), b.readInt16BE(h + 6)]
  o.writeUInt16BE(400, 4); o.writeUInt16BE(5, 6); o.writeUInt16BE(0x40, 62)
  o.writeUInt16BE(0xe000, 64); o.writeUInt16BE(0xe0ff, 66)
  o.writeInt16BE(up, 68); o.writeInt16BE(down, 70); o.writeUInt16BE(Math.max(0, up), 74); o.writeUInt16BE(Math.max(0, -down), 76)
  return o
}
/** Şekil numaraları korunur; kullanılmayan şekillerin çizimi ve yazıyla ilgisi olmayan tablolar atılır. */
export function subset(b: Buffer, chars: number[], given?: Map<number, number>): Buffer {
  const all = tables(b)
  if (!all) throw new Error('Bu yazı tipi kullanılamıyor.')
  const find = given ? (c: number): number => given.get(c) ?? 0 : glyphs(b)
  const [glyf, loca] = [all.get('glyf')!, all.get('loca')!]
  const long = b.readInt16BE(all.get('head')!.at + 50) === 1
  const count = b.readUInt16BE(all.get('maxp')!.at + 4)
  const spot = (g: number): [number, number] => {
    const at = (i: number): number => long ? b.readUInt32BE(loca.at + i * 4) : b.readUInt16BE(loca.at + i * 2) * 2
    return [glyf.at + at(g), at(g + 1) - at(g)]
  }
  const map = [...new Set(chars)].map((c) => [c, find(c)] as const).filter(([c, g]) => g > 0 && g < count && c <= 0xffff).sort((x, y) => x[0] - y[0])
  const keep = new Set([0, ...map.map(([, g]) => g)])
  const open = [...keep]
  while (open.length) {
    const [at, size] = spot(open.pop()!)
    if (size < 10 || b.readInt16BE(at) >= 0) continue
    for (let p = at + 10, more = true; more;) {
      const flags = b.readUInt16BE(p)
      const g = b.readUInt16BE(p + 2)
      if (g < count && !keep.has(g)) { keep.add(g); open.push(g) }
      p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0)
      more = !!(flags & 0x20)
    }
  }
  const newLoca = Buffer.alloc((count + 1) * 4)
  const parts: Buffer[] = []
  let size = 0
  for (let g = 0; g < count; g++) {
    newLoca.writeUInt32BE(size, g * 4)
    if (!keep.has(g)) continue
    const [at, n] = spot(g)
    const pad = (4 - (n % 4)) % 4
    parts.push(b.subarray(at, at + n), Buffer.alloc(pad))
    size += n + pad
  }
  newLoca.writeUInt32BE(size, count * 4)

  const segs = [...map, [0xffff, 0] as const]
  const c = Buffer.alloc(12 + 16 + segs.length * 8)
  c.writeUInt16BE(1, 2); c.writeUInt16BE(3, 4); c.writeUInt16BE(1, 6); c.writeUInt32BE(12, 8)
  const k = segs.length
  const pow = 2 ** Math.floor(Math.log2(k))
  ;[4, 16 + k * 8, 0, k * 2, pow * 2, Math.log2(pow), (k - pow) * 2].forEach((v, i) => c.writeUInt16BE(v, 12 + i * 2))
  segs.forEach(([ch, g], i) => {
    c.writeUInt16BE(ch, 26 + i * 2)
    c.writeUInt16BE(ch, 28 + k * 2 + i * 2)
    c.writeUInt16BE(ch === 0xffff ? 1 : (g - ch) & 0xffff, 28 + k * 4 + i * 2)
  })
  const take = (n: string): Buffer | null => { const t = all.get(n); return t ? Buffer.from(b.subarray(t.at, t.at + t.size)) : null }
  const head = take('head')!
  head.writeInt16BE(1, 50); head.writeUInt32BE(0, 8)
  const post = Buffer.alloc(32)
  take('post')?.copy(post, 0, 0, 32)
  post.writeUInt32BE(0x00030000, 0)
  const out: [string, Buffer][] = ([['OS/2', take('OS/2') ?? (given ? os2(b, all) : null)], ['cmap', c], ['cvt ', take('cvt ')], ['fpgm', take('fpgm')], ['glyf', Buffer.concat(parts)], ['head', head], ['hhea', take('hhea')], ['hmtx', take('hmtx')], ['loca', newLoca], ['maxp', take('maxp')], ['name', take('name') ?? (given ? Buffer.from([0, 0, 0, 0, 0, 6]) : null)], ['post', post], ['prep', take('prep')]] as [string, Buffer | null][])
    .filter((x): x is [string, Buffer] => !!x[1])
  const dir = Buffer.alloc(12 + out.length * 16)
  const p2 = 2 ** Math.floor(Math.log2(out.length))
  dir.writeUInt32BE(0x00010000, 0)
  ;[out.length, p2 * 16, Math.log2(p2), (out.length - p2) * 16].forEach((v, i) => dir.writeUInt16BE(v, 4 + i * 2))
  let at = dir.length
  const body: Buffer[] = []
  out.forEach(([n, data], i) => {
    const full = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])
    let sum = 0
    for (let q = 0; q < full.length; q += 4) sum = (sum + full.readUInt32BE(q)) >>> 0
    dir.write(n, 12 + i * 16, 'latin1')
    dir.writeUInt32BE(sum, 16 + i * 16); dir.writeUInt32BE(at, 20 + i * 16); dir.writeUInt32BE(data.length, 24 + i * 16)
    body.push(full); at += full.length
  })
  return Buffer.concat([dir, ...body])
}
