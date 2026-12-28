// Zig'i Rust'ın bağlayıcısı ve C derleyicisi yapan küçük betikler; çıktısı ortam değişkenleridir (CI bunları $GITHUB_ENV'e ekler).
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
const t = process.env.CARGO_BUILD_TARGET, win = t.includes('windows')
const zig = process.env.ZIG ?? execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import ziglang,os;print(os.path.join(os.path.dirname(ziglang.__file__),"zig"))']).toString().trim().replaceAll('\\', '/')
const dir = resolve('ara-zig'); mkdirSync(dir, { recursive: true })
const make = (name, tool) => {
  const f = join(dir, name + (process.platform === 'win32' ? '.bat' : '.sh'))
  writeFileSync(f, process.platform === 'win32' ? `@"${zig}" ${tool} %*\r\n` : `#!/bin/bash\na=()\nfor x in "$@"; do case "$x" in --target=*) ;; *) a+=("$x");; esac; done\nexec "${zig}" ${tool} "\${a[@]}"\n`)
  chmodSync(f, 0o755); return f
}
if (win) {
  // Rust'ın Windows seçeneklerini zig'e çeviren küçük program; adına göre derleyici, arşivleyici ya da kaynak derleyicisi olur.
  execFileSync('rustc', ['--edition', '2024', '-O', '--target', 'x86_64-pc-windows-msvc', '-o', join(dir, 'zigcc.exe'), 'uyg/arac/zigbag.rs'], { stdio: ['ignore', 'inherit', 'inherit'] })
  for (const n of ['zigc++', 'zigar', 'windres']) copyFileSync(join(dir, 'zigcc.exe'), join(dir, `${n}.exe`))
  if (process.env.GITHUB_PATH) appendFileSync(process.env.GITHUB_PATH, `${dir}\n`)
}
const id = t.replaceAll('-', '_'), link = `CARGO_TARGET_${id.toUpperCase()}_LINKER`
// Linux'ta pencere, sistemin kendi kitaplıklarına sistemin bağlayıcısıyla bağlanır; zig yalnız motoru bağlar.
console.log((win ? [`ZIG=${zig}`, `${link}=${join(dir, 'zigcc.exe')}`, `CC_${id}=${join(dir, 'zigcc.exe')}`, `CXX_${id}=${join(dir, 'zigc++.exe')}`, `AR_${id}=${join(dir, 'zigar.exe')}`] : [`MEDPDF_MOTOR_BAGLAYICI=${make('cc', 'cc -target x86_64-linux-gnu.2.31')}`]).join('\n'))
