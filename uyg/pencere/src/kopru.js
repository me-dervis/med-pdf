// Arayüzün `window.medpdf` nesnesi. src/preload/index.ts ile aynı işlevleri verir; istekler çekirdeğe ikili iletiyle gider.
(() => {
  if (window.medpdf || window.top !== window) return
  const PLATFORM = '%PLATFORM%'
  const T = new TextEncoder(), D = new TextDecoder()
  /** [JSON boyu u32][ek sayısı u32][ek boyları u64…][JSON][ekler]; baytlar JSON'da {"$b": sıra} durur. */
  const encode = (v) => {
    const parts = []
    const json = T.encode(JSON.stringify(v, (_, x) => x instanceof Uint8Array ? { $b: parts.push(x) - 1 } : x instanceof ArrayBuffer ? { $b: parts.push(new Uint8Array(x)) - 1 } : x))
    const out = new Uint8Array(8 + parts.length * 8 + json.length + parts.reduce((n, p) => n + p.length, 0))
    const d = new DataView(out.buffer)
    d.setUint32(0, json.length, true); d.setUint32(4, parts.length, true)
    parts.forEach((p, i) => d.setBigUint64(8 + i * 8, BigInt(p.length), true))
    let at = 8 + parts.length * 8
    for (const p of [json, ...parts]) { out.set(p, at); at += p.length }
    return out
  }
  const decode = (buf) => {
    const d = new DataView(buf), n = d.getUint32(0, true), k = d.getUint32(4, true)
    let at = 8 + k * 8 + n
    const parts = Array.from({ length: k }, (_, i) => { const m = Number(d.getBigUint64(8 + i * 8, true)); const p = new Uint8Array(buf, at, m); at += m; return p })
    const text = D.decode(new Uint8Array(buf, 8 + k * 8, n))
    return k ? JSON.parse(text, (_, v) => v && typeof v === 'object' && typeof v.$b === 'number' ? parts[v.$b] : v) : JSON.parse(text)
  }
  const call = async (channel, ...args) => {
    const r = decode(await window.__TAURI_INTERNALS__.invoke('cagir', encode(args), { headers: { kanal: channel } }))
    if (r.error !== undefined) throw new Error(r.error)
    return r.value
  }
  /** Sayfa görüntüsünü açar; biçimi motordaki `topla.rs` yazar. */
  const unpack = (b) => {
    if (!b.packed) return b
    const s = new Uint32Array(b.data.slice().buffer), out = new Uint32Array(b.width * b.height)
    for (let i = 0, at = 0; i < s.length;) {
      const h = s[i++], end = at + (h >>> 1)
      if (h & 1) { out.fill(s[i++], at, end); at = end } else while (at < end) out[at++] = s[i++]
    }
    return { width: b.width, height: b.height, data: new Uint8Array(out.buffer) }
  }
  /*SINAMA*/
  const heard = new Map()
  // Arayüz henüz dinlemiyorken basılan son kısayol, dinlemeye başlayınca verilir.
  let early = null
  const on = (channel, fn) => { if (!heard.has(channel)) heard.set(channel, new Set()); heard.get(channel).add(fn); if (channel === 'command' && early) { const v = early; early = null; setTimeout(() => fn(v)) } return () => heard.get(channel).delete(fn) }
  const fire = (channel, v) => { if (channel === 'command' && !heard.get(channel)?.size) return void (early = v); for (const fn of [...heard.get(channel) ?? []]) fn(v) }
  Object.defineProperty(window, '__medpdfOlay', { value: fire })

  // Sayfa dosyanın yolunu göremez; Windows'ta dosya nesnesi pencereye verilir, yolu orası bulur. Diğerlerinde bırakılan dosyaları pencere kendisi alır.
  let drops = 0
  const pathsOf = (files) => new Promise((done) => {
    if (PLATFORM !== 'win32') return done([])
    const id = ++drops
    const off = on('dosya', (m) => { if (m.id === id) { off(); done(m.paths) } })
    window.chrome.webview.postMessageWithAdditionalObjects(`medpdf-dosya:${id}`, files)
  })
  const settle = (s) => { document.documentElement.spellcheck = s.spelling === true; return s }
  const c = (channel) => (...a) => call(channel, ...a)
  Object.defineProperty(window, 'medpdf', { value: Object.freeze({
    ready: () => call('ready').then((r) => { settle(r.settings); return r }),
    openDialog: c('open:dialog'), openPaths: c('open:paths'), openFiles: async (f) => call('open:paths', await pathsOf(f)), unlock: c('open:password'), cancelUnlock: c('open:cancel'), recover: c('recovery:open'), discardRecovery: c('recovery:discard'),
    close: c('doc:close'), save: (id, as = false) => call('doc:save', id, as), undo: c('doc:undo'), redo: c('doc:redo'), properties: c('doc:properties'), savePage: c('doc:page'),
    setSettings: (s) => call('settings:set', s).then(settle), clearRecent: c('recent:clear'), fullScreen: c('window:fullScreen'), quit: c('window:quit'), setTheme: c('window:theme'), onRecent: (fn) => on('recent', fn),
    print: c('doc:print'), render: (id, page, scale, crisp = false) => call('doc:render', id, page, scale, crisp).then(unpack), text: c('doc:text'), marks: c('doc:marks'), notes: c('doc:notes'), search: c('doc:search'), pageAttachments: c('doc:pageAttachments'),
    edit: c('doc:edit'), insert: c('doc:insert'), addAttachment: c('attachment:add'), openAttachment: c('attachment:open'), saveAttachment: c('attachment:save'),
    findCards: c('sign:cards'), pickCertificate: c('sign:pickFile'), certificateInfo: c('sign:fileInfo'), sign: c('doc:sign'), saveSigned: c('doc:saveSigned'), signatures: c('doc:signatures'),
    tool: c('tool:run'), cancelTool: c('tool:cancel'), pickFiles: c('tool:files'), onProgress: (fn) => on('tool:progress', fn), links: c('doc:links'), media: c('doc:media'), drawing: c('doc:drawing'), editPage: c('doc:editPage'), lineAt: c('doc:lineAt'), reading: c('doc:reading'),
    openLink: c('link:open'), trusted: c('trust:list'), addTrusted: c('trust:add'), removeTrusted: c('trust:remove'), checkUpdate: c('update:check'), installUpdate: c('update:install'), updatePage: c('update:page'),
    onUpdate: (fn) => on('update:state', fn), onCommand: (fn) => on('command', fn), onOpenPaths: (fn) => on('open-paths', fn), onLeaving: (fn) => { leave = fn }
  }) })

  // Pencere kapanırken arayüz yarım yazıyı bitirir. Soru yinelendikçe “sürüyor” (null) denir; yanıt kesilirse pencere arayüzü takılmış sayar.
  let leave = async () => true, leaving = 0
  on('leaving', (id) => {
    void call('window:leaving', id, null)
    if (leaving === id) return
    leaving = id
    void leave().catch(() => true).then((ok) => call('window:leaving', id, ok))
  })

  // Çekirdeğin çözemediği resmi tarayıcı çözer.
  on('resim', async ({ id }) => {
    const png = await call('resim:al', id).then(async (b) => {
      const img = await createImageBitmap(new Blob([b]))
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height
      cv.getContext('2d').drawImage(img, 0, 0)
      return new Uint8Array(await (await new Promise((ok) => cv.toBlob(ok, 'image/png'))).arrayBuffer())
    }).catch(() => null)
    await call('resim:ver', id, png)
  })

  // Kısayollar. macOS'ta sistem menüsü karşılar.
  const KEYS = { 'o': 'open', 's': 'save', '+s': 'saveAs', 'p': 'print', '+v': 'speak', '4': 'reflow', '+r': 'turnView', '+a': 'tools', 'd': 'properties', 'k': 'preferences', 'w': 'close', 'e': 'marks', '+e': 'edit', 'f': 'find', '-': 'zoomOut', '0': 'fit', '1': 'actual', '2': 'fitPage', 'h': 'read', 'l': 'present', '+n': 'goPage' }
  const command = (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return
    if (['+', '=', 'Add'].includes(e.key) || e.code === 'NumpadAdd') return 'zoomIn'
    if (e.code === 'NumpadSubtract') return 'zoomOut'
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1]
    // Türkçe klavyede harf, basılan tuşun yerine değil üstünde yazana göre bulunur.
    const key = digit ?? e.key.toLocaleLowerCase('en')
    return KEYS[(e.shiftKey ? '+' : '') + key]
  }
  if (PLATFORM !== 'darwin') addEventListener('keydown', (e) => { const k = command(e); if (k) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat || k.startsWith('zoom')) fire('command', k) } }, true)
  // Sayfanın kendi menüsü (geri, yeniden yükle…) uygulamada anlamsızdır; yazı alanlarında öneri ve pano menüsü kalır.
  addEventListener('contextmenu', (e) => { if (!e.target.closest?.('input, textarea, [contenteditable]')) e.preventDefault() })
  addEventListener('dragover', (e) => e.preventDefault())

  if (PLATFORM === 'darwin') return void addEventListener('DOMContentLoaded', () => bar(false))
  addEventListener('DOMContentLoaded', () => bar(true))
  /** Başlık çubuğu: pencere düğmeleri ve (Windows dışında) sürükleme. */
  function bar(buttons) {
    if (PLATFORM !== 'win32') addEventListener('mousedown', (e) => {
      if (e.button || !e.target.closest?.('.titlebar') || e.target.closest('button, input, .menu')) return
      void call(e.detail === 2 ? 'window:max' : 'window:drag')
    })
    if (!buttons) return
    const css = document.createElement('style')
    css.textContent = `:root{--caption:138px}.caption{position:fixed;top:0;right:0;height:39px;display:flex;z-index:40;app-region:no-drag;color:var(--ink)}.caption button{width:46px;display:grid;place-items:center;background:none;border:0;color:inherit;cursor:default;border-radius:0}.caption button:hover{background:color-mix(in srgb,currentColor 12%,transparent)}.caption button:last-child:hover{background:#c42b1c;color:#fff}.caption svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1}body:has(.app.present) .caption{display:none}`
    document.head.append(css)
    const box = document.createElement('div')
    box.className = 'caption'
    const icon = { min: 'M0 5.5h10', max: 'M.5.5h9v9h-9z', back: 'M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z', close: 'M0 0l10 10M10 0L0 10' }
    const make = (name, label, path) => { const b = document.createElement('button'); b.type = 'button'; b.tabIndex = -1; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = `<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${path}"/></svg>`; b.onclick = () => void call(name); box.append(b); return b }
    make('window:min', 'Simge durumuna küçült', icon.min)
    const max = make('window:max', 'Ekranı kapla', icon.max)
    make('window:quit', 'Pencereyi kapat', icon.close)
    on('buyuk', (yes) => { max.title = yes ? 'Önceki boyut' : 'Ekranı kapla'; max.setAttribute('aria-label', max.title); max.querySelector('path').setAttribute('d', yes ? icon.back : icon.max) })
    document.body.append(box)
    // Bir pencere açıkken sayfanın geri kalanı tıklanamaz; pencere düğmeleri o sırada da çalışmalı.
    const under = (e) => e.target.closest?.('.caption') ? null : [...box.children].find((b) => { const r = b.getBoundingClientRect(); return r.width && e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom })
    for (const k of ['pointerdown', 'mousedown', 'mouseup', 'click']) addEventListener(k, (e) => { const b = document.querySelector('dialog[open]') && under(e); if (!b) return; e.preventDefault(); e.stopImmediatePropagation(); if (k === 'click') b.onclick() }, true)
  }
})()
