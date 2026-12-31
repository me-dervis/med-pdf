// Pakete giren Rust ve arayüz parçalarının lisans metinlerini tek dosyada toplar.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function licences(root, triple, out) {
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--manifest-path', join(root, 'uyg/Cargo.toml'), ...(triple ? ['--filter-platform', triple] : [])], { maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'inherit'] }))
  const list = meta.packages.filter((p) => p.source).map((p) => ({ name: `${p.name} ${p.version}`, licence: p.license ?? '', dir: dirname(p.manifest_path) }))
  const { dependencies = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  for (const n of new Set([...Object.keys(dependencies), 'react', 'react-dom'])) {
    const dir = join(root, 'node_modules', n)
    if (existsSync(join(dir, 'package.json'))) { const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); list.push({ name: `${p.name} ${p.version}`, licence: String(p.license ?? ''), dir }) }
  }
  /** Aynı metin bir kez yazılır, altındaki parçalar başında sayılır. */
  const texts = new Map()
  for (const p of list) {
    const files = readdirSync(p.dir, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|copying|notice|unlicense)/i.test(f.name)).map((f) => readFileSync(join(p.dir, f.name), 'utf8').replace(/\r/g, '').trim())
    for (const t of files.length ? files : ['(Metin paketin içinde yok; lisansın adı parçanın yanında yazar.)']) texts.set(t, [...(texts.get(t) ?? []), `${p.name} (${p.licence})`])
  }
  writeFileSync(out, [...texts].map(([t, names]) => `${names.join('\n')}\n\n${t}\n`).join(`\n${'='.repeat(80)}\n\n`))
  return list.length
}
