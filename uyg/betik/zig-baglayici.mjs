// Zig'i Rust'ın bağlayıcısı ve C derleyicisi yapan küçük betikler; çıktısı ortam değişkenleridir (CI bunları $GITHUB_ENV'e ekler).
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
const t = process.env.CARGO_BUILD_TARGET, win = t.includes('windows')
const zig = process.env.ZIG ?? execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import ziglang,os;print(os.path.join(os.path.dirname(ziglang.__file__),"zig"))']).toString().trim().replaceAll('\\', '/')
const goal = win ? 'x86_64-windows-gnu' : 'x86_64-linux-gnu.2.31'
const dir = resolve('ara-zig'); mkdirSync(dir, { recursive: true })
const make = (name, tool) => {
  const f = join(dir, name + (process.platform === 'win32' ? '.bat' : '.sh'))
  writeFileSync(f, process.platform === 'win32' ? `@"${zig}" ${tool} %*\r\n` : `#!/bin/bash\na=()\nfor x in "$@"; do case "$x" in --target=*) ;; *) a+=("$x");; esac; done\nexec "${zig}" ${tool} "\${a[@]}"\n`)
  chmodSync(f, 0o755); return f
}
const id = t.replaceAll('-', '_'), link = `CARGO_TARGET_${id.toUpperCase()}_LINKER`
const cc = make('cc', `cc -target ${goal}`)
// Linux'ta pencere, sistemin kendi kitaplıklarına sistemin bağlayıcısıyla bağlanır; zig yalnız motoru bağlar.
console.log((win ? [`${link}=${cc}`, `CC_${id}=${cc}`, `CXX_${id}=${make('cxx', `c++ -target ${goal}`)}`, `AR_${id}=${make('ar', 'ar')}`] : [`MEDPDF_MOTOR_BAGLAYICI=${cc}`]).join('\n'))
