// Paketlenmiş uygulama gerçek bir belgeyi çiziyor mu? Bütünüyle kırmızı bir PDF yapılır, ekran görüntüsünde o kırmızı aranır.
// node uyg/betik/kirmizi.mjs yaz <pdf>   |   node uyg/betik/kirmizi.mjs bak <png>
import { readFileSync, writeFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
const [, , op, file] = process.argv
if (op === 'yaz') {
  const draw = '0.88 0.06 0.12 rg 0 0 595 842 re f', parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Count 1/Kids[3 0 R]>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R>>', `<</Length ${draw.length}>>\nstream\n${draw}\nendstream`]
  let out = '%PDF-1.4\n'
  const at = parts.map((p, i) => { const n = out.length; out += `${i + 1} 0 obj\n${p}\nendobj\n`; return n })
  writeFileSync(file, `${out}xref\n0 5\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size 5/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF\n`)
} else {
  const b = readFileSync(file), data = []
  let w, h, depth, type
  for (let i = 8; i < b.length;) {
    const n = b.readUInt32BE(i), k = b.toString('latin1', i + 4, i + 8), d = b.subarray(i + 8, i + 8 + n)
    if (k === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9] } else if (k === 'IDAT') data.push(d)
    i += n + 12
  }
  const size = { 2: 3, 6: 4 }[type] * depth / 8, line = w * size, raw = inflateSync(Buffer.concat(data))
  if (!size) throw new Error(`Beklenmeyen PNG türü: ${type}`)
  let last = Buffer.alloc(line), red = 0
  for (let y = 0; y < h; y++) {
    const f = raw[y * (line + 1)], now = Buffer.from(raw.subarray(y * (line + 1) + 1, (y + 1) * (line + 1)))
    for (let x = 0; x < line; x++) {
      const a = x < size ? 0 : now[x - size], up = last[x], c = x < size ? 0 : last[x - size], p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c)
      now[x] += [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : c][f]
    }
    const s = depth / 8
    for (let x = 0; x < line; x += size) if (now[x] > 170 && now[x + s] < 90 && now[x + 2 * s] < 90) red++
    last = now
  }
  const share = red / (w * h)
  console.log(`${file}: ${w}x${h}, sayfa rengi yüzde ${(share * 100).toFixed(1)}`)
  process.exit(share > 0.05 ? 0 : 1)
}
