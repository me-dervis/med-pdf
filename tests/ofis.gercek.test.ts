/** Kurulu gerçek Office ile dener; yavaş olduğu için yalnızca OFIS=1 ile çalışır. */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { officeToPdf } from '../src/main/office'

test.runIf(process.env.OFIS).each(['a.docx', 'a.rtf', 'a.xlsx', 'a.pptx'])('%s Office ile açılır ve PDF olur', async (f) => {
  const path = `${process.env.CIKTI}/${f}`.replaceAll('/', '\\')
  const pdf = await officeToPdf(path)
  writeFileSync(`${path}.pdf`, pdf)
  const d = PdfDocument.open(await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), pdf)
  const text = Array.from({ length: d.pageCount }, (_, i) => d.text(i).map((t) => t.text).join(' ')).join(' ')
  d.close()
  // Word, RTF'de harfleri ayrı parçalara bölebilir; boşluklar karşılaştırılmaz.
  expect(text.replace(/\s+/g, '')).toContain('YıllıkSatışÖzeti')
  expect(text.replace(/\s+/g, '')).toContain('İçAnadolu')
}, 200_000)
