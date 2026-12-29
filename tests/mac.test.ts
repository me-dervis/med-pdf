import { readFile } from 'node:fs/promises'
import { expect, test, vi } from 'vitest'
vi.mock('electron', () => ({ app: {}, dialog: {} }))
import { canReplace, plistVersion } from '../src/main/mac-home'

test('Mac: yalnızca yeni sürüm eskisinin yerine geçer', () => {
  expect(canReplace('0.21.6', { exists: false })).toBe(true)
  expect(canReplace('0.21.6', { exists: true, version: '0.21.5' })).toBe(true)
  expect(canReplace('0.21.10', { exists: true, version: '0.21.9' })).toBe(true)
  expect(canReplace('0.21.5', { exists: true, version: '0.21.5' })).toBe(false)
  expect(canReplace('0.21.5', { exists: true, version: '0.22.0' })).toBe(false)
  expect(canReplace('0.21.5', { exists: true, version: null })).toBe(false)
})
test('Mac: sürüm bilgi dosyasından okunur', () => {
  expect(plistVersion('<dict><key>CFBundleShortVersionString</key>\n    <string>0.21.4</string><key>CFBundleVersion</key><string>9</string></dict>')).toBe('0.21.4')
  expect(plistVersion('bplist00')).toBeNull()
})

test('sistem menüsündeki her komutun arayüzde karşılığı var', async () => {
  const menu = await readFile('uyg/pencere/src/mac.rs', 'utf8'), app = await readFile('src/renderer/App.tsx', 'utf8')
  const ids = [...menu.matchAll(/&it\("(\w+)"/g)].map((m) => m[1]).filter((id) => id !== 'quit')
  const commands = app.slice(app.indexOf('const commands:'), app.indexOf('const now = {'))
  expect(ids.length).toBeGreaterThan(20)
  expect(ids.filter((id) => !new RegExp(`\\b${id}: \\(`).test(commands))).toEqual([])
})
