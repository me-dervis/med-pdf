// Simgeyi ve kurulum görsellerini üretir: npx electron scripts/make-assets.cjs
const { app, BrowserWindow } = require('electron')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const root = join(__dirname, '..')
const font = readFileSync(join(root, 'node_modules/@fontsource-variable/commissioner/files/commissioner-latin-wght-normal.woff2')).toString('base64')

// Köşesi kıvrık kâğıt ve ona takılı pirinç ataş: uygulamanın iki temel öğesi.
const mark = `<path d="M286 176h330l170 170v462a40 40 0 0 1-40 40H286a40 40 0 0 1-40-40V216a40 40 0 0 1 40-40Z" fill="#fbfcf9"/>
<path d="M616 176v130a40 40 0 0 0 40 40h130Z" fill="#b9cbbf"/>
<path d="M356 470h318M356 566h318" stroke="#b9cbbf" stroke-width="40" stroke-linecap="round"/>
<path d="M610 640v128a92 92 0 0 1-184 0V600" fill="none" stroke="#dcb762" stroke-width="0"/>
<path d="M352 300V122a74 74 0 0 1 148 0v232a46 46 0 0 1-92 0V176" fill="none" stroke="#dcb762" stroke-width="38" stroke-linecap="round"/>`
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><rect x="64" y="64" width="896" height="896" rx="200" fill="#17503b"/><g transform="translate(51 76) scale(.9)">${mark}</g></svg>`
const svg = (w) => `<svg viewBox="200 30 620 840" width="${w}">${mark}</svg>`
const pages = {
  icon: [1024, 1024, icon],
  sidebar: [164, 314, `<div style="height:100%;background:#1f6b4f;padding:26px 20px;display:flex;flex-direction:column">${svg(112)}<b style="margin-top:auto;font-size:25px;letter-spacing:-.02em;color:#fff">MED-PDF</b></div>`],
  header: [150, 57, `<div style="height:100%;background:#fff;display:flex;align-items:center;justify-content:flex-end;gap:10px;padding-right:14px">${icon.replace('width="1024" height="1024"', 'width="36" height="36"')}<b style="font-size:16px;color:#1f6b4f">MED-PDF</b></div>`],
  dmg: [600, 400, `<div style="height:100%;background:#f3f5f4;color:#1d2523;padding:34px;text-align:center"><b style="font-size:27px;letter-spacing:-.02em">MED-PDF’i Uygulamalar’a sürükle</b><svg style="position:absolute;left:255px;top:205px" width="90" height="40" viewBox="0 0 90 40"><path d="M4 20h78M64 5l18 15-18 15" fill="none" stroke="#1f6b4f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`]
}
function bmp(image) {
  const { width, height } = image.getSize()
  const src = image.toBitmap()
  const row = Math.ceil((width * 3) / 4) * 4
  const out = Buffer.alloc(54 + row * height)
  out.write('BM'); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10); out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18); out.writeInt32LE(height, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28); out.writeUInt32LE(row * height, 34)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) src.copy(out, 54 + (height - 1 - y) * row + x * 3, (y * width + x) * 4, (y * width + x) * 4 + 3)
  return out
}
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {}) // görseller arasında uygulama kapanmasın
process.on('unhandledRejection', (e) => { console.error(e); app.exit(1) })
app.whenReady().then(async () => {
  mkdirSync(join(root, 'build'), { recursive: true })
  for (const [name, [w, h, body]] of Object.entries(pages)) {
    const win = new BrowserWindow({ width: w, height: h, useContentSize: true, show: false, frame: false, transparent: name === 'icon', webPreferences: { offscreen: true } })
    const html = `<!doctype html><meta charset=utf-8><style>@font-face{font-family:C;font-weight:100 900;src:url(data:font/woff2;base64,${font})}*{box-sizing:border-box}body{margin:0;width:${w}px;height:${h}px;overflow:hidden;font-family:C}b{font-weight:600}svg{display:block}</style>${body}`
    await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(r => setTimeout(r, 150)))')
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h })
    const file = { icon: 'icon.png', sidebar: 'installerSidebar.bmp', header: 'installerHeader.bmp', dmg: 'background.png' }[name]
    writeFileSync(join(root, 'build', file), file.endsWith('.bmp') ? bmp(img) : img.toPNG())
    if (file.endsWith('.bmp')) writeFileSync(join(root, 'test-results', `${name}.png`), img.toPNG())
    console.log(file, img.getSize())
    win.destroy()
  }
  app.exit(0)
})
