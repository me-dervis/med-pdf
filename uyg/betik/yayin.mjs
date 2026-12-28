// Dört platformun paketlerini tek klasörde toplar, güncelleme listelerini birleştirir ve her dosyanın özetini denetler.
// node uyg/betik/yayin.mjs <paketler> <çıktı>   Paketler `paket-<platform>` klasörlerindedir.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [from, to] = process.argv.slice(2)
const { version } = JSON.parse(readFileSync('uyg/pencere/tauri.conf.json', 'utf8'))
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== `v${version}`) throw new Error(`Etiket ${process.env.GITHUB_REF_NAME}, sürüm ${version}`)
mkdirSync(to, { recursive: true })
/** Listenin dosya bölümü: `files:` altındaki girintili satırlar. */
const entries = (y) => /^files:\n((?:[ -].*\n)+)/m.exec(y)[1]
const lists = new Map()
for (const d of readdirSync(from).sort()) for (const f of readdirSync(join(from, d))) {
  if (!statSync(join(from, d, f)).isFile() || f === 'builder-debug.yml') continue
  if (!f.endsWith('.yml')) { cpSync(join(from, d, f), join(to, f), { errorOnExist: true, force: false }); continue }
  const y = readFileSync(join(from, d, f), 'utf8').replaceAll('\r', ''), was = lists.get(f)
  // İki Mac paketi ayrı makinelerde yapılır; ikisi de aynı listede olmalı.
  lists.set(f, was ? was.replace(entries(was), () => entries(was) + entries(y)) : y)
}
for (const n of ['latest.yml', 'latest-mac.yml', 'latest-linux.yml']) if (!lists.has(n)) throw new Error(`Eksik: ${n}`)
for (const [name, y] of lists) {
  if (!y.includes(`version: ${version}\n`)) throw new Error(`${name} başka sürümün listesi`)
  const files = [...entries(y).matchAll(/- url: (\S+)\n\s+sha512: (\S+)\n(?:\s+size: (\d+))?/g)]
  for (const [, url, sum, size] of files) {
    const b = existsSync(join(to, url)) ? readFileSync(join(to, url)) : null
    if (!b || createHash('sha512').update(b).digest('base64') !== sum || size && +size !== b.length) throw new Error(`${name}: ${url} eksik ya da özeti tutmuyor`)
  }
  writeFileSync(join(to, name), y)
  console.log(name, files.map((f) => f[1]).join(' '))
}
const all = readdirSync(to)
for (const e of [`MED-PDF-Kurulum-${version}.exe`, `MED-PDF-${version}-arm64.dmg`, `MED-PDF-${version}-x64.dmg`, `MED-PDF-${version}-x86_64.AppImage`, `MED-PDF-${version}-amd64.deb`]) if (!all.includes(e)) throw new Error(`Eksik: ${e}`)
for (const e of ['arm64', 'x64']) if (!lists.get('latest-mac.yml').includes(`${e}.dmg`)) throw new Error(`latest-mac.yml: ${e} yok`)
