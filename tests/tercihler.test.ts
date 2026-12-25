import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { pdfDate } from '../src/engine/pdf-document'
import { cleanSettings, DEFAULTS, SettingsStore } from '../src/main/settings'

let dir: string
let file: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'medpdf-tercih-')); file = join(dir, 'tercihler.json') })
afterEach(() => rm(dir, { recursive: true, force: true }))

test('bozuk ya da tanınmayan tercihlerin yerine varsayılan gelir', async () => {
  expect(cleanSettings(null)).toEqual(DEFAULTS)
  expect(cleanSettings({ zoom: 99, layout: 'x', remember: 'evet', author: `  A\u0007yşe ${'x'.repeat(200)}` })).toEqual({ ...DEFAULTS, author: `Ayşe ${'x'.repeat(75)}` })
  await writeFile(file, '{ yarım')
  const s = new SettingsStore(file)
  await s.load()
  expect(s.settings).toEqual(DEFAULTS)
})

test('son dosyalar sıralanır, sayfası hatırlanır, kapatılınca diskten de silinir', async () => {
  const s = new SettingsStore(file)
  s.set({ ...DEFAULTS, reopen: true })
  for (let i = 0; i < 15; i++) s.opened(`/d/${i}.pdf`, `${i}.pdf`)
  s.setPage('/d/9.pdf', 4)
  s.opened('/d/9.pdf', '9.pdf')
  s.setSession(['/d/9.pdf'])
  await s.flush()
  const t = new SettingsStore(file)
  await t.load()
  expect(t.recent).toHaveLength(12)
  expect(t.recent[0]).toEqual({ path: '/d/9.pdf', name: '9.pdf', page: 4 })
  expect(t.session).toEqual(['/d/9.pdf'])
  t.set({ ...t.settings, remember: false, reopen: false })
  t.opened('/d/gizli.pdf', 'gizli.pdf')
  await t.flush()
  expect(await readFile(file, 'utf8')).not.toContain('.pdf')
})

test('PDF tarihleri', () => {
  expect(pdfDate("D:20261224153000+03'00'")).toBe(Date.UTC(2026, 11, 24, 12, 30))
  expect(pdfDate('D:20261224153000Z')).toBe(Date.UTC(2026, 11, 24, 15, 30))
  expect(pdfDate('D:2026')).toBe(new Date(2026, 0, 1).getTime())
  expect(pdfDate('dün')).toBeNull()
  expect(pdfDate('D:20261399')).toBeNull()
})
