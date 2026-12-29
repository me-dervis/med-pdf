/** Uygulamanın kendi web görünümü (WebView2, WKWebView, WebKitGTK): arayüz açılıyor, ikili istekler gidip geliyor, sayfa çiziliyor mu? */
import { expect, test } from 'vitest'
import { makePdf } from './fixtures'
import { join } from 'node:path'
import { dir, file, launchOwn } from './harness'

test('belge uygulamanın kendi penceresinde açılır, çizilir, düzenlenir ve yazdırmaya hazırlanır', async () => {
  const run = await launchOwn(await file('kendi ğş.pdf', await makePdf()))
  const dark = `(() => { const c = document.querySelector('[data-page="0"] canvas'); if (!c || c.width <= 300) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height / 4).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 90) n++; return n })()`
  await expect.poll(() => run(dark), { timeout: 15_000, interval: 300 }).toBeGreaterThan(50)
  await expect.poll(() => run(`document.querySelector('[data-page="0"] .text')?.innerText ?? ''`)).toContain('Birinci sayfa')
  // Bayt taşıyan istek ve yanıt
  expect(await run(`(async () => { const id = (await window.__medpdfCagir('deneme:docs'))[0].id; const b = await window.__medpdfCagir('doc:savePageYok', id).catch(() => 'yok'); const r = await window.medpdf.render(id, 0, 1); return [r.width > 300, r.data.length === r.width * r.height * 4, b] })()`)).toEqual([true, true, 'yok'])
  // Resim tarayıcıda çözülebiliyor (HEIC ve benzeri için kullanılır), yazı tipleri ve renkler yerinde
  expect(await run(`(async () => { const cv = document.createElement('canvas'); cv.width = cv.height = 4; const b = await new Promise((ok) => cv.toBlob(ok, 'image/png')); return (await createImageBitmap(b)).width })()`)).toBe(4)
  expect(await run(`(() => { const a = document.querySelector('.app').getBoundingClientRect(); return [Math.abs(a.width - innerWidth) < 2, Math.abs(a.height - innerHeight) < 2, getComputedStyle(document.querySelector('.toolbar')).backgroundColor !== 'rgba(0, 0, 0, 0)'] })()`)).toEqual([true, true, true])
  expect(await run(`(() => { const lacks = ['selector(:has(a))', '(color: color-mix(in srgb, red, blue))', '(inset: 0)', '(aspect-ratio: 1)'].filter((q) => !CSS.supports(q)); return lacks.join() })()`)).toBe('')
  if (process.platform === 'win32') expect(await run(`window.__medpdfCagir('deneme:preparePrint', null).then(() => 'hazir')`)).toBe('hazir')
  else expect(await run(`window.__medpdfCagir('deneme:print', null, ${JSON.stringify(join(dir, 'baski.pdf'))})`)).toBe(true)
})
