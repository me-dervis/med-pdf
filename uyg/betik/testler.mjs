// Dizilmiş paketin (paket.mjs) motoruyla pencere testlerini koşar: node uyg/betik/testler.mjs [vitest seçenekleri]
import { execFileSync } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
const name = process.env.MEDPDF_AD ?? 'MED-PDF-RUST', arch = process.env.MEDPDF_ISLEMCI ?? process.arch
const os = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform], exe = os === 'win' ? '.exe' : ''
const out = resolve('dist', `hazir-${os}-${arch}`), app = join(out, `${name}.app/Contents`)
const bin = os === 'mac' ? join(app, 'MacOS') : out, res = os === 'mac' ? join(app, 'Resources') : os === 'linux' ? join(out, 'kaynak') : out
const lib = { win: 'embedpdf.dll', mac: 'libembedpdf.dylib', linux: 'libembedpdf.so' }[os]
const target = process.env.CARGO_TARGET_DIR ?? resolve('uyg/target')
execFileSync('cargo', ['build', '--release', '--manifest-path', 'uyg/Cargo.toml', '-p', 'med-pdf', '--features', 'sinama'], { stdio: 'inherit' })
const env = { ...process.env, MEDPDF_EXE: join(target, process.env.CARGO_BUILD_TARGET ?? '', 'release', `med-pdf${exe}`), MEDPDF_MOTOR: `${join(bin, `medpdf-motor${exe}`)}|${join(res, lib)}`, MEDPDF_DIL: join(res, 'dil'), MEDPDF_KAYNAK: res }
const vitest = [resolve('node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=2', ...(process.argv[2] ? process.argv.slice(2) : ['.e2e.'])]
const [cmd, args] = os === 'linux' ? ['xvfb-run', ['-a', '-s', '-screen 0 1400x1000x24', 'dbus-run-session', '--', process.execPath, ...vitest]] : [process.execPath, vitest]
// Testler gerçek güncelleme adresine bağlanmaz.
const source = join(res, 'guncelleme.txt'), aside = `${source}.sakli`, has = existsSync(source)
if (has) renameSync(source, aside)
try { execFileSync(cmd, args, { stdio: 'inherit', env }) } finally { if (has) renameSync(aside, source) }
