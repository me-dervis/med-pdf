import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { dmgUrl, fetchDmg, pickDmg, repository } from '../src/main/mac-update'

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'medpdf-mac-')) })
afterEach(() => rm(dir, { recursive: true, force: true }))
const sha = (b: Uint8Array): string => createHash('sha512').update(b).digest('base64')

test('Mac güncellemesi: işlemciye uygun kurulum dosyası seçilir', () => {
  const files = ['MED-PDF-1.0.0-x64.zip', 'MED-PDF-1.0.0-arm64.zip', 'MED-PDF-1.0.0-x64.dmg', 'MED-PDF-1.0.0-arm64.dmg'].map((url) => ({ url, sha512: 'a' }))
  expect(pickDmg(files, true)?.url).toBe('MED-PDF-1.0.0-arm64.dmg')
  expect(pickDmg(files, false)?.url).toBe('MED-PDF-1.0.0-x64.dmg')
  expect(pickDmg(files.slice(0, 2), true)).toBeNull()
  expect(pickDmg([{ url: 'https://baska.site/arm64.dmg', sha512: 'a' }, { url: '../arm64.dmg', sha512: 'a' }], true)).toBeNull()
  expect(repository('owner: me-dervis\nrepo: med-pdf\nprovider: github\n')).toBe('me-dervis/med-pdf')
  expect(repository('provider: generic\n')).toBeNull()
  expect(dmgUrl('a/b', '1.0.0', 'x.dmg')).toBe('https://github.com/a/b/releases/download/v1.0.0/x.dmg')
})
test('Mac güncellemesi: sağlam dosya bir kez iner, bozuk dosya açılmaz, eskiler silinir', async () => {
  const data = new Uint8Array(300_000).map((_, i) => i % 251)
  const file = { url: 'MED-PDF-1.0.0-arm64.dmg', sha512: sha(data), size: data.length }
  await writeFile(join(dir, 'MED-PDF-0.9.0-arm64.dmg'), 'eski')
  let calls = 0
  const seen: number[] = []
  const get = (body: Uint8Array, status = 200) => async (): Promise<Response> => { calls++; return new Response(body as never, { status }) }
  const run = (fetch: () => Promise<Response>, f = file): Promise<string> => fetchDmg({ dir, file: f, url: 'x', fetch, percent: (n) => seen.push(n) })
  await expect(run(get(data.slice(5)))).rejects.toThrow('bozuk')
  await expect(run(get(new Uint8Array(), 404))).rejects.toThrow('404')
  expect(await readdir(dir)).toEqual([])
  const path = await run(get(data))
  expect(sha(await readFile(path))).toBe(file.sha512)
  expect(seen.at(-1)).toBe(100)
  await run(get(data))
  expect(calls).toBe(3)
})
