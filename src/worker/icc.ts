/** Standart sRGB tanımından üretilen küçük ICC profili; başka bir firmanın profili kullanılmaz. */
export function srgb(): Uint8Array {
  const s15 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeInt32BE(Math.round(n * 65536)); return b }
  const xyz = (...v: number[]): Buffer => Buffer.concat([Buffer.from('XYZ \0\0\0\0', 'latin1'), ...v.map(s15)])
  const text = (t: string): Buffer => Buffer.from(`text\0\0\0\0${t}\0`, 'latin1')
  const name = 'sRGB IEC61966-2.1 (MED-PDF)'
  const desc = Buffer.alloc(12 + name.length + 1 + 78)
  desc.write('desc', 0, 'latin1'); desc.writeUInt32BE(name.length + 1, 8); desc.write(name, 12, 'latin1')
  const curve = Buffer.alloc(12 + 1024 * 2)
  curve.write('curv', 0, 'latin1'); curve.writeUInt32BE(1024, 8)
  for (let i = 0; i < 1024; i++) { const v = i / 1023; curve.writeUInt16BE(Math.round(65535 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)), 12 + i * 2) }
  const tags: [string, Buffer][] = [['desc', desc], ['cprt', text('Kamu mali')], ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', xyz(0.4360, 0.2225, 0.0139)], ['gXYZ', xyz(0.3851, 0.7169, 0.0971)], ['bXYZ', xyz(0.1431, 0.0606, 0.7141)], ['rTRC', curve], ['gTRC', curve], ['bTRC', curve]]
  const table = Buffer.alloc(4 + tags.length * 12)
  table.writeUInt32BE(tags.length, 0)
  const body: Buffer[] = []
  const placed = new Map<Buffer, number>()
  let at = 128 + table.length
  tags.forEach(([k, d], i) => {
    if (!placed.has(d)) { placed.set(d, at); const pad = Buffer.alloc((4 - d.length % 4) % 4); body.push(d, pad); at += d.length + pad.length }
    table.write(k, 4 + i * 12, 'latin1'); table.writeUInt32BE(placed.get(d)!, 8 + i * 12); table.writeUInt32BE(d.length, 12 + i * 12)
  })
  const head = Buffer.alloc(128)
  head.writeUInt32BE(at, 0); head.writeUInt32BE(0x02100000, 8); head.write('mntrRGB XYZ ', 12, 'latin1')
  ;[2026, 1, 1].forEach((v, i) => head.writeUInt16BE(v, 24 + i * 2))
  head.write('acsp', 36, 'latin1')
  ;[0.9642, 1, 0.8249].forEach((v, i) => s15(v).copy(head, 68 + i * 4))
  return Buffer.concat([head, table, ...body])
}
