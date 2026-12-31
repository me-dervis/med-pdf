// Uygulamayı derler, dosyalarını bir klasöre dizer ve kurulum paketini yapar.
// node uyg/betik/paket.mjs [--dizme-yalniz]   MEDPDF_AD=MED-PDF asıl uygulamayı, varsayılan deneme uygulamasını paketler.
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { licences } from './lisanslar.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const os = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]
const arch = process.env.MEDPDF_ISLEMCI ?? process.arch
const name = process.env.MEDPDF_AD ?? 'MED-PDF'
const real = name === 'MED-PDF'
const id = real ? 'org.medpdf.app' : 'org.medpdf.rust'
const { version } = JSON.parse(readFileSync(join(root, 'uyg/pencere/tauri.conf.json'), 'utf8'))
const repo = real ? process.env.GITHUB_REPOSITORY ?? '' : ''
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
const node = (file, ...args) => run(process.execPath, [join(root, 'node_modules', file), ...args])

node('electron-vite/bin/electron-vite.js', 'build')
if (os === 'win') createRequire(import.meta.url)(join(root, 'native/derle.cjs'))()
const link = process.env.MEDPDF_MOTOR_BAGLAYICI, triple = process.env.CARGO_BUILD_TARGET ?? ''
const cargo = (...a) => run('cargo', ['build', '--release', '--manifest-path', 'uyg/Cargo.toml', ...a], { TAURI_CONFIG: JSON.stringify({ productName: name, identifier: id }), ...(link && a.includes('medpdf-motor') && { [`CARGO_TARGET_${triple.toUpperCase().replaceAll('-', '_')}_LINKER`]: link }) })
cargo('-p', 'medpdf-motor'); cargo('-p', 'med-pdf')
const target = process.env.CARGO_TARGET_DIR ?? join(root, 'uyg/target')
const built = process.env.CARGO_BUILD_TARGET ? join(target, process.env.CARGO_BUILD_TARGET, 'release') : join(target, 'release')
const exe = os === 'win' ? '.exe' : ''
const lib = { win: 'embedpdf.dll', mac: 'libembedpdf.dylib', linux: 'libembedpdf.so' }[os]
const libs = process.env.MEDPDF_YEREL ?? join(root, 'yerel', `${process.platform}-${arch}`)

const out = join(root, 'dist', `hazir-${os}-${arch}`)
rmSync(out, { recursive: true, force: true })
const app = os === 'mac' ? join(out, `${name}.app/Contents`) : out
const bin = os === 'mac' ? join(app, 'MacOS') : out, res = os === 'mac' ? join(app, 'Resources') : os === 'linux' ? join(out, 'kaynak') : out
for (const d of [bin, res]) mkdirSync(d, { recursive: true })
const put = (from, to) => { if (!existsSync(from)) throw new Error(`Eksik: ${from}`); cpSync(from, to, { recursive: true }) }
const main = os === 'linux' ? name.toLowerCase() : name
// Linux'ta önce gerekenlere bakan küçük başlatıcı çalışır.
put(join(built, `med-pdf${exe}`), join(bin, main + (os === 'linux' ? '-asil' : exe)))
if (os === 'linux') put(join(root, 'uyg/betik/linux-baslat.sh'), join(bin, main))
put(join(built, `medpdf-motor${exe}`), join(bin, `medpdf-motor${exe}`))
put(join(libs, lib), join(res, lib))
// Tarama, sayfaları yan yana okurken PDFium'un ayrı dosyadaki sekiz kopyasını kullanır.
const copies = Array.from({ length: 8 }, (_, i) => join(res, lib.replace(/(\.\w+)$/, `-${i + 1}$1`)))
for (const c of copies) put(join(libs, lib), c)
put(join(root, 'yerel/dil'), join(res, 'dil'))
mkdirSync(join(res, 'lisans'), { recursive: true })
for (const f of readdirSync(libs).filter((f) => /LICENSE/.test(f))) put(join(libs, f), join(res, 'lisans', f))
put(join(root, 'src/engine/fonts/OFL.txt'), join(res, 'lisans/OFL.txt'))
licences(root, triple, join(res, 'lisans/PARCALAR.txt'))
if (repo) writeFileSync(join(res, 'guncelleme.txt'), repo)
if (os === 'win') {
  put(join(root, 'native/bin/medpdf-yazdir.exe'), join(res, 'medpdf-yazdir.exe'))
  const loader = join(built, 'WebView2Loader.dll')
  if (existsSync(loader)) put(loader, join(bin, 'WebView2Loader.dll'))
}
if (os === 'mac') {
  put(join(root, 'uyg/pencere/simge/icon.icns'), join(res, 'icon.icns'))
  writeFileSync(join(app, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>${name}</string><key>CFBundleDisplayName</key><string>${name}</string><key>CFBundleExecutable</key><string>${main}</string>
<key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleIconFile</key><string>icon.icns</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleDevelopmentRegion</key><string>tr</string><key>CFBundleLocalizations</key><array><string>tr</string><string>en</string></array>
<key>LSMinimumSystemVersion</key><string>11.0</string><key>LSApplicationCategoryType</key><string>public.app-category.productivity</string><key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeName</key><string>PDF belgesi</string><key>CFBundleTypeRole</key><string>Editor</string><key>LSHandlerRank</key><string>Alternate</string>
<key>CFBundleTypeExtensions</key><array><string>pdf</string></array><key>LSItemContentTypes</key><array><string>com.adobe.pdf</string></array></dict></array>
</dict></plist>
`)
  // Apple sertifikası olmadan yerel imza: hiç imzasız paketi macOS "hasar görmüş" diye reddeder.
  for (const f of [join(res, lib), ...copies, join(bin, 'medpdf-motor'), join(out, `${name}.app`)]) run('codesign', ['--force', '--sign', '-', f])
}
// deb paketleyicisi bu klasöre yazar.
if (os === 'linux') mkdirSync(join(out, 'resources'), { recursive: true })
if (os === 'linux') for (const f of [main, `${main}-asil`, 'medpdf-motor']) chmodSync(join(bin, f), 0o755)
if (process.argv.includes('--dizme-yalniz')) process.exit()
node('electron-builder/cli.js', '--config', 'uyg/betik/paket.config.cjs', `--${os}`, `--${arch}`, '--prepackaged', os === 'mac' ? join(out, `${name}.app`) : out, '--publish', 'never')
