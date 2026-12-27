import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { canOpenExternally, safeFileName, writeAtomic } from '../src/main/files'

test('ek adları klasör dışına çıkamaz', () => {
  expect(safeFileName('..\\..\\Windows\\a.txt')).toBe('a.txt')
  expect(safeFileName('../../etc/passwd')).toBe('passwd')
  expect(safeFileName('..')).toBe('ek')
  expect(safeFileName('CON.txt')).toBe('_CON.txt')
  expect(safeFileName('şartname.pdf')).toBe('şartname.pdf')
  // Uzun adın başı ve uzantısı kalır.
  const long = safeFileName(`${'KURŞUNSUZ '.repeat(20)}SON.docx`)
  expect(long).toMatch(/^KURŞUNSUZ .*\.docx$/); expect(long.length).toBeLessThanOrEqual(150)
})
test('yalnızca bilinen türler dışarıda açılır', () => {
  for (const n of ['a.exe', 'a.txt.exe', 'a.lnk', 'a.html', 'a.docm', 'a', 'a.exe. ', 'fatura\u202Etxt.exe']) expect(canOpenExternally(n), n).toBe(false)
  for (const n of ['a.txt', 'A.DOCX', 'b.png']) expect(canOpenExternally(n), n).toBe(true)
})

test('hedef dosyayı başka bir program kısa süre açık tutsa da kayıt tamamlanır', async () => {
  const d = await fsp.mkdtemp(join(os.tmpdir(), 'medpdf-test-'))
  const p = join(d, 'a.pdf')
  await fsp.writeFile(p, 'eski')
  const other = await fsp.open(p, 'r')
  setTimeout(() => void other.close(), 500)
  await writeAtomic(p, Buffer.from('yeni'))
  expect(await fsp.readFile(p, 'utf8')).toBe('yeni')
  expect(await fsp.readdir(d)).toEqual(['a.pdf'])
  await fsp.rm(d, { recursive: true })
})
