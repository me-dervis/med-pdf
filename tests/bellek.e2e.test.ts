/** Uzun taramada bellek: 8 GB'lık bilgisayar taklit edilir, uygulamanın kendi süreçlerinin (web görünümü hariç) en yüksek belleğine bakılır.
 * Ayrılan bellek ölçülür. Süreçlerin sayısı çekirdeğin tuttuğu en yüksek değerdir; toplam 25 ms arayla örneklenir, bir anı kaçırırsa yalnızca düşük çıkar.
 * Yalnızca Windows: sınırlar orada ölçüldü. Mac ve Linux süreç başına bu sayacı tutmaz; ekip boyu, belge kopyaları ve kayıt her yerde aynı koddur. */
import { concatTransformationMatrix } from '@cantoo/pdf-lib'
import jpeg from 'jpeg-js'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { afterEach, expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { scanPdf } from './fixtures'
import { drawn, file, host, launch, tool, values } from './harness'

const MB = 2 ** 20, PAGES = 6, SIZE = { w: 2480, h: 3508 }
/** Belge 80 MB olur; belgenin fazladan her kopyası sonuçta görünür. */
const FILL = 80 * MB / PAGES
type Role = 'ana' | 'belge' | 'is'

/** 300 dpi taranmış belge. Görüntü, JPEG açıklama bölümleriyle büyütülür; üretmesi çabuktur, okunması değişmez. */
async function scan(angle: number): Promise<Uint8Array> {
  const { doc, font } = await newDocument(false), p = doc.addPage([595, 842]), [c, s] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)]
  p.pushOperators(concatTransformationMatrix(c, s, -s, c, 0, 0))
  for (let k = 0; k < 14; k++) p.drawText('Her ayın sonunda satış raporu yazılır ve müdüre iletilir', { x: 80, y: 720 - k * 40, size: 13, font })
  const d = PdfDocument.open(await loadPdfium(await readFile(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), await doc.save())
  const b = d.render(0, SIZE.w / 595)
  d.close()
  expect([b.width, b.height].map((n, i) => Math.abs(n - [SIZE.w, SIZE.h][i]) < 4)).toEqual([true, true])
  const image = jpeg.encode({ width: b.width, height: b.height, data: b.data }, 80).data
  const part = Buffer.alloc(65535 + 2, 32); part.writeUInt16BE(0xfffe, 0); part.writeUInt16BE(65535, 2)
  const full = Buffer.concat([image.subarray(0, 2), ...Array<Buffer>(Math.round(FILL / part.length)).fill(part), image.subarray(2)])
  return scanPdf(PAGES, () => full, { w: b.width, h: b.height })
}

/** Uygulamanın süreçlerini izler. Süreç kapansa da tutamağı açık kaldığı için en yüksek değeri sonradan okunur. */
async function watch(own: number) {
  const { default: koffi } = await import('koffi')
  const k = koffi.load('kernel32.dll'), nt = koffi.load('ntdll.dll')
  const snap = k.func('void *CreateToolhelp32Snapshot(uint32 f, uint32 pid)'), first = k.func('bool Process32FirstW(void *h, void *e)'), next = k.func('bool Process32NextW(void *h, void *e)')
  const open = k.func('void *OpenProcess(uint32 access, bool inherit, uint32 pid)'), close = k.func('bool CloseHandle(void *h)'), memory = k.func('bool K32GetProcessMemoryInfo(void *h, void *m, uint32 size)')
  const ask = nt.func('int32 NtQueryInformationProcess(void *h, int32 kind, void *b, uint32 size, void *got)')
  const all = new Map<number, { role: Role; h: unknown }>()
  // PROCESSENTRY32W: pid 8, üst süreç 32, ad 44. PROCESS_MEMORY_COUNTERS_EX: en yüksek ayrılan 64, ayrılan 72.
  const list = (): { pid: number; from: number; name: string }[] => {
    const h = snap(2, 0), e = Buffer.alloc(568), out = []
    e.writeUInt32LE(568, 0)
    for (let ok = first(h, e); ok; ok = next(h, e)) out.push({ pid: e.readUInt32LE(8), from: e.readUInt32LE(32), name: e.toString('utf16le', 44).split('\0')[0].toLowerCase() })
    close(h)
    return out
  }
  const at = (h: unknown, i: number): number => { const m = Buffer.alloc(80); m.writeUInt32LE(80, 0); return memory(h, m, 80) ? Number(m.readBigUInt64LE(i)) / MB : 0 }
  const root = list().find((p) => p.pid === own)!.from
  let top = 0
  const look = (): void => {
    for (const p of list()) if (!all.has(p.pid) && (p.pid === root || p.from === root && p.name !== 'msedgewebview2.exe')) {
      const h = open(0x1000, false, p.pid), b = Buffer.alloc(4096)
      if (!h) continue
      // Komut satırı: medpdf-motor <kitaplık> belge|is
      const line = p.pid !== root && ask(h, 60, b, 4096, null) === 0 ? b.toString('utf16le', 16, 16 + b.readUInt16LE(0)) : ''
      all.set(p.pid, { h, role: p.pid === root ? 'ana' : /\sis(\s|$)/.test(line) ? 'is' : 'belge' })
    }
    top = Math.max(top, [...all.values()].reduce((n, p) => n + at(p.h, 72), 0))
  }
  look()
  const timer = setInterval(look, 25)
  return {
    /** Her türden en büyük sürecin en yüksek belleği ve hepsinin aynı andaki toplamı (MB). */
    stop() {
      clearInterval(timer)
      const peak: Record<Role, number> = { ana: 0, belge: 0, is: 0 }
      for (const p of all.values()) { peak[p.role] = Math.max(peak[p.role], Math.round(at(p.h, 64))); close(p.h) }
      return { ...peak, toplam: Math.round(top) }
    }
  }
}
let seen: Awaited<ReturnType<typeof watch>> | null = null
afterEach(() => { seen?.stop(); seen = null })

/** MB; ölçülen en yüksek değerlerin yüzde 7-10 üstü (derleme sunucusunda da ölçüldü). Kazanç büyürse sınır da indirilir. */
for (const [name, angle, id, limit] of [
  ['düz belge aranabilir olurken', 0, 'ocr', { ana: 200, belge: 300, is: 500, toplam: 720 }],
  ['eğri belge aranabilir olurken', 0.8, 'ocr', { ana: 200, belge: 300, is: 930, toplam: 1160 }],
  ['düz belge düzenlenebilir olurken', 0, 'scanEdit', { ana: 200, belge: 300, is: 540, toplam: 790 }],
  ['eğri belge düzenlenebilir olurken', 0.8, 'scanEdit', { ana: 200, belge: 300, is: 930, toplam: 1180 }]
] as const) test.skipIf(process.platform !== 'win32')(`${name} bellek 8 GB'lık bilgisayara sığar`, async () => {
  // Çekirdek, toplam ve boş bellek (GB). Ekip boyu böylece testin koştuğu makineye bağlı kalmaz.
  process.env.MEDPDF_TEST_MAKINE ??= '8,8,3'
  // Windows'un dil paketi her bilgisayarda yok; eğri sayfa hepsinde aynı motorla okunsun.
  if (angle) process.env.MEDPDF_TESSERACT = '1'
  else delete process.env.MEDPDF_TESSERACT
  const f = await file('tarama.pdf', await scan(angle))
  await launch(f)
  await drawn(0)
  const [doc] = await host<{ id: string; pid: number }[]>('docs')
  seen = await watch(doc.pid)
  const r = await tool(id, doc.id, values(id))
  const used = seen.stop()
  seen = null
  console.log(`${name}, MB: ${JSON.stringify(used)}`)
  expect(r!.message).toMatch(id === 'ocr' ? /^\d{3,} sözcük tanındı/ : new RegExp(`^${PAGES} sayfa düzenlenebilir`))
  const over = Object.entries(limit).flatMap(([k, max]) => { const n = used[k as keyof typeof used]; return n > max ? [`${k}: ${n} MB, sınır ${max} MB, ${n - max} MB fazla`] : [] })
  expect(over).toEqual([])
}, 90_000)
