// Yazdırma yardımcısını Windows'la gelen C# derleyicisiyle derler; ek kurulum gerekmez.
const { execFileSync } = require('node:child_process')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')

module.exports = () => {
  const windows = process.env.SystemRoot ?? 'C:\\Windows'
  const net = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const meta = join(windows, 'System32', 'WinMetadata')
  mkdirSync(join(__dirname, 'bin'), { recursive: true })
  const refs = [join(meta, 'Windows.Foundation.winmd'), join(meta, 'Windows.Graphics.winmd'),
    ...['System.Runtime', 'System.Runtime.WindowsRuntime', 'System.Runtime.InteropServices.WindowsRuntime'].map((n) => join(net, `${n}.dll`))]
  execFileSync(join(net, 'csc.exe'), ['/nologo', '/codepage:65001', '/target:winexe', '/platform:x64', '/optimize+',
    `/out:${join(__dirname, 'bin', 'medpdf-yazdir.exe')}`, ...refs.map((r) => `/r:${r}`), join(__dirname, 'yazdir.cs')], { stdio: 'inherit' })
}
if (require.main === module) module.exports()
