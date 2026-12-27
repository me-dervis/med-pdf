import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let dir = ''
vi.mock('electron', () => ({ app: { getPath: () => dir, getVersion: () => '1.2.3' } }))
const { logEngine } = await import('../src/main/engine-log')
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'medpdf-gunluk-')) })
afterEach(() => rm(dir, { recursive: true, force: true }))
const entry = { why: 'MEMORY', exit: 71, op: 'apply', documentMB: 418 }

test('motorun durma nedeni yerel dosyaya eklenir', async () => {
  await logEngine(entry)
  await logEngine({ ...entry, why: 'TIMEOUT', exit: null })
  const lines = (await readFile(join(dir, 'motor-gunlugu.txt'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  expect(lines).toMatchObject([{ ...entry, version: '1.2.3' }, { why: 'TIMEOUT', exit: null }])
})
test('günlük büyüyünce baştan başlar', async () => {
  await writeFile(join(dir, 'motor-gunlugu.txt'), 'x'.repeat(100_001))
  await logEngine(entry)
  expect((await stat(join(dir, 'motor-gunlugu.txt'))).size).toBeLessThan(1000)
})
