/** Arşiv, baskı ve erişilebilirlik ön denetimi ile PDF/A'ya çevirme. Denetim, resmî bir doğrulayıcının yerini tutmaz. */
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFDocument } from '@cantoo/pdf-lib'
import { createHash } from 'node:crypto'
import { rasterize } from '../engine/content'
import type { Report } from '../shared/tools'
import { words } from './compare'
import { annotations, decoded, fontInfo, plainName, scanPage, unpredict, type Usage } from './content-scan'
import { srgb } from './icc'
import { eachDict, finish, load, sanitize, using, type Env } from './jobs'
import { overlay, type Sheet } from './overlay'

export type Profile = 'a' | 'x' | 'e' | 'ua' | 'print'
type Lines = Report['lines']
const N = PDFName.of
const NAMES: Record<Profile, string> = { a: 'PDF/A (arşiv)', x: 'PDF/X-4 (baskı)', e: 'PDF/E (teknik belge)', ua: 'PDF/UA (erişilebilirlik)', print: 'Baskı öncesi genel' }
const MEDIA = new Set(['Movie', 'Sound', 'Screen', '3D', 'RichMedia'])
const FORBIDDEN = new Set([...MEDIA, 'TrapNet'])
const ACTIONS = new Set(['JavaScript', 'Launch', 'Sound', 'Movie', 'ResetForm', 'ImportData', 'Hide', 'SetOCGState', 'Rendition', 'Trans', 'GoTo3DView'])
const text = (o: unknown): string => o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : ''
const dict = (d: PDFDict | undefined, k: string): PDFDict | undefined => { const v = d?.lookup(N(k)); return v instanceof PDFDict ? v : undefined }
const xmpOf = (doc: PDFDocument): string => { const m = doc.catalog.lookup(N('Metadata')); return m instanceof PDFStream ? Buffer.from(decoded(m)).toString('utf8') : '' }
/** "Sayfa 1, 2, 5" biçimi; uzun listeler kısalır. */
const where = (p: number[]): string => p.length > 8 ? `${p.slice(0, 8).map((x) => x + 1).join(', ')} ve ${p.length - 8} sayfa daha` : p.map((x) => x + 1).join(', ')

/** Sayfa başına kullanım ile PDF/A'ya engel olan sayfalar. */
function inspect(doc: PDFDocument): { usage: Usage[]; missing: Map<string, number[]>; by: (f: (u: Usage) => boolean) => number[] } {
  const usage = doc.getPages().map((p) => scanPage(doc, p))
  const missing = new Map<string, number[]>()
  usage.forEach((u, i) => { for (const f of u.fonts) { const { name, embedded } = fontInfo(f); if (!embedded && missing.get(name)?.at(-1) !== i) missing.set(name, [...missing.get(name) ?? [], i]) } })
  return { usage, missing, by: (f) => usage.flatMap((u, i) => f(u) ? [i] : []) }
}
function intents(doc: PDFDocument): { kind: string; channels: number }[] {
  const a = doc.catalog.lookup(N('OutputIntents'))
  if (!(a instanceof PDFArray)) return []
  return a.asArray().map((r) => doc.context.lookup(r)).filter((x) => x instanceof PDFDict).map((d) => { const p = d.lookup(N('DestOutputProfile')); return { kind: plainName(d.lookup(N('S'))), channels: p instanceof PDFStream ? p.dict.lookupMaybe(N('N'), PDFNumber)?.asNumber() ?? 0 : 0 } })
}

export function check(doc: PDFDocument, profile: Profile, images: { page: number; dpi: number }[] = []): Lines {
  const out: Lines = []
  const say = (good: boolean, ok: string, bad: string, pages?: number[]): void => { out.push(good ? { text: ok, state: 'ok' } : { text: pages?.length ? `${bad} (sayfa ${where(pages)})` : bad, state: 'bad', ...(pages?.length && { page: pages[0] }) }) }
  const note = (t: string, pages?: number[]): void => { out.push({ text: pages?.length ? `${t} (sayfa ${where(pages)})` : t, state: 'info', ...(pages?.length && { page: pages[0] }) }) }
  const { missing, by, usage } = inspect(doc)
  const goal = intents(doc)
  const xmp = xmpOf(doc)
  const names = dict(doc.catalog, 'Names')
  let scripts = !!names?.lookup(N('JavaScript'))
  let [acts, lzw, transfer, interpolate, moving] = [false, false, false, false, false]
  eachDict(doc, (d) => {
    const s = plainName(d.lookup(N('S')))
    if (s === 'JavaScript') scripts = true
    if (ACTIONS.has(s) && (d.has(N('JS')) || d.has(N('F')) || d.has(N('Type')) || ['Launch', 'ResetForm', 'Hide'].includes(s))) acts = true
    if (d.has(N('AA'))) acts = true
    const f = d.lookup(N('Filter'))
    if ((f instanceof PDFArray ? f.asArray().map(plainName) : [plainName(f)]).includes('LZWDecode')) lzw = true
    if (d.has(N('TR')) || d.has(N('HTP')) || (d.has(N('TR2')) && plainName(d.lookup(N('TR2'))) !== 'Default')) transfer = true
    if (String(d.lookup(N('Interpolate'))) === 'true') interpolate = true
  })
  const pages = doc.getPages()
  const kinds = pages.map((p) => annotations(p).map((a) => ({ a, kind: plainName(a.lookup(N('Subtype'))) })))
  const annots = (f: (a: PDFDict, kind: string) => boolean): number[] => kinds.flatMap((l, i) => l.some(({ a, kind }) => f(a, kind)) ? [i] : [])
  const media = annots((_, k) => MEDIA.has(k))
  moving = media.length > 0
  const fonts = (): void => { if (!missing.size) say(true, 'Bütün yazı tipleri gömülü', ''); else for (const [n, p] of missing) say(false, '', `“${n}” yazı tipi gömülü değil`, p) }
  const files = !!names?.lookup(N('EmbeddedFiles')) || annots((_, k) => k === 'FileAttachment').length > 0

  if (profile === 'a' || profile === 'x' || profile === 'e') fonts()
  if (profile !== 'print') say(!doc.isEncrypted, 'Şifre yok', 'Belge şifreli')
  if (profile === 'a' || profile === 'e' || profile === 'x') {
    say(!scripts && !acts, 'JavaScript ve yasak işlem yok', scripts ? 'Belgede JavaScript var' : 'Kendiliğinden çalışan ya da yasak bir işlem var')
    say(!lzw, 'Yasak sıkıştırma yok', 'LZW sıkıştırması kullanılmış')
  }
  if (profile === 'a' || profile === 'x') say(!moving, 'Ses, video ve 3B içerik yok', 'Ses, video ya da 3B içerik var', media)
  if (profile === 'a') {
    const claim = /pdfaid:part(?:>|=")\s*(\d)/.exec(xmp)?.[1]
    say(!!claim, `Belge kendini PDF/A-${claim} olarak tanıtıyor`, 'Belgede PDF/A tanımı yok')
    const target = goal.find((g) => g.kind === 'GTS_PDFA1')?.channels ?? 0
    say(target > 0, 'Çıktı renk profili var', 'Çıktı renk profili yok')
    const cmyk = by((u) => u.colors.has('cmyk')); const rgb = by((u) => u.colors.has('rgb'))
    say(!cmyk.length || target === 4, 'CMYK renkler tanımlı', 'Profilsiz CMYK renk var', cmyk)
    say(!rgb.length || target === 3, 'RGB renkler tanımlı', 'Profilsiz RGB renk var', rgb)
    say(!transfer && !interpolate, 'Yasak çizim ayarı yok', 'Aktarım eğrisi ya da resim yumuşatma ayarı var')
    const look = annots((a, k) => !['Popup', 'Link'].includes(k) && !(dict(a, 'AP')?.lookup(N('N'))))
    say(!look.length, 'Bütün notların görünümü var', 'Görünümü olmayan not ya da alan var', look)
    const flags = annots((a, k) => { const f = a.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0; return k !== 'Popup' && ((f & 4) === 0 || (f & (1 | 2 | 32)) !== 0) })
    say(!flags.length, 'Not ayarları uygun', 'Yazdırılmayan ya da gizli not var', flags)
    say(!files || claim === '3', files ? 'Ekler PDF/A-3 ile uyumlu' : 'Ek yok', 'Ekli dosya var; yalnızca PDF/A-3 ek taşıyabilir')
    say(!dict(doc.catalog, 'AcroForm')?.has(N('XFA')), 'XFA formu yok', 'XFA formu var')
    say(!by((u) => u.ps).length, 'PostScript parçası yok', 'PostScript parçası var', by((u) => u.ps))
    note('Yazı tiplerinin iç tutarlılığı ve bütün PDF/A kuralları denetlenmez. Resmî teslimden önce veraPDF gibi bir doğrulayıcı kullan.')
  }
  if (profile === 'x' || profile === 'print') {
    if (profile === 'x') say(goal.some((g) => g.kind === 'GTS_PDFX'), 'Baskı koşulu (OutputIntent) var', 'Baskı koşulu (OutputIntent) yok')
    const rgb = by((u) => u.colors.has('rgb'))
    if (rgb.length) note('RGB renk var; matbaa CMYK isteyebilir', rgb); else out.push({ text: 'RGB renk yok', state: 'ok' })
    const trim = pages.flatMap((p, i) => p.node.has(N('TrimBox')) || p.node.has(N('ArtBox')) ? [] : [i])
    say(!trim.length, 'Kesim sınırı bütün sayfalarda var', 'Kesim sınırı (TrimBox) yok', trim)
    const bleed = pages.flatMap((p, i) => { const [t, b] = [p.getTrimBox(), p.getBleedBox()]; return b.width - t.width < 2 * 8 || b.height - t.height < 2 * 8 ? [i] : [] })
    say(!bleed.length, 'En az 3 mm taşma payı var', '3 mm taşma payı yok', bleed)
    const low = images.filter((i) => i.dpi < 200)
    say(!low.length, images.length ? 'Resimlerin çözünürlüğü yeterli' : 'Resim yok', `200 dpi altında resim var, en düşüğü ${Math.round(Math.min(...low.map((l) => l.dpi)))} dpi`, [...new Set(low.map((l) => l.page))])
    const spots = [...new Set(usage.flatMap((u) => [...u.spots]))]
    note(spots.length ? `Özel renkler: ${spots.join(', ')}` : 'Özel renk yok')
    const clear = by((u) => u.transparent)
    if (clear.length) note('Saydamlık var; eski baskı sistemleri düzleştirme isteyebilir', clear)
    if (profile === 'print') fonts()
    const extra = annots((_, k) => !['Link', 'Popup', 'PrinterMark', 'TrapNet'].includes(k))
    if (extra.length) note('Sayfada not ya da form alanı var', extra)
  }
  if (profile === 'ua') {
    const marked = String(dict(doc.catalog, 'MarkInfo')?.lookup(N('Marked')) ?? '') === 'true'
    const tree = dict(doc.catalog, 'StructTreeRoot')
    say(marked && !!tree, 'Belge etiketli', 'Belge etiketli değil; ekran okuyucu başlıkları ve sırayı bilemez')
    say(!!text(doc.catalog.lookup(N('Lang'))), `Dil: ${text(doc.catalog.lookup(N('Lang')))}`, 'Belgenin dili yazılmamış')
    say(!!doc.getTitle()?.trim(), 'Belge başlığı var', 'Belge başlığı yok')
    say(String(dict(doc.catalog, 'ViewerPreferences')?.lookup(N('DisplayDocTitle')) ?? '') === 'true', 'Pencerede başlık gösteriliyor', 'Pencerede başlık yerine dosya adı gösteriliyor')
    let [figures, silent] = [0, 0]
    eachDict(doc, (d) => { if (plainName(d.lookup(N('S'))) === 'Figure' && d.has(N('P'))) { figures++; if (!text(d.lookup(N('Alt'))) && !text(d.lookup(N('ActualText')))) silent++ } })
    say(!silent, figures ? 'Resimlerin açıklaması var' : 'Etiketli resim yok', `${figures} resimden ${silent} tanesinin açıklaması yok`)
    const tabs = annots(() => true).filter((i) => plainName(pages[i].node.lookup(N('Tabs'))) !== 'S')
    say(!tabs.length, 'Sekme sırası belge yapısına göre', 'Sekme sırası belge yapısına göre değil', tabs)
    const mute = annots((a, k) => k === 'Widget' && !text(a.lookup(N('TU'))) && !text(dict(a, 'Parent')?.lookup(N('TU'))))
    say(!mute.length, 'Form alanlarının açıklaması tam', 'Açıklaması olmayan form alanı var', mute)
    fonts()
    const empty = by((u) => !u.fonts.size && u.images.length > 0)
    say(!empty.length, 'Yalnızca resimden oluşan sayfa yok', 'Yalnızca resimden oluşan sayfa var; yazıları tanıt', empty)
    note('Okuma sırasının ve açıklamaların doğruluğunu ancak insan denetleyebilir.')
  }
  if (profile === 'e') note('PDF/E için temel koşullar denetlendi; 3B içerik denetlenmez.')
  return out
}

/** Resimlerin sayfadaki gerçek çözünürlüğü. */
const resolutions = (env: Env, bytes: Uint8Array): Promise<{ page: number; dpi: number }[]> => using(env.m, bytes, '', (d) => {
  const out: { page: number; dpi: number }[] = []
  const walk = (o: number, page: number, p: number): void => {
    const kind = d.m.FPDFPageObj_GetType(o)
    if (kind === 5) for (let i = 0; i < d.m.FPDFFormObj_CountObjects(o); i++) walk(d.m.FPDFFormObj_GetObject(o, i), page, p)
    if (kind !== 3) return
    d.withMem(32, (q) => { if (d.m.FPDFImageObj_GetImageMetadata(o, p, q)) { const [x, y] = [d.view().getFloat32(q + 8, true), d.view().getFloat32(q + 12, true)]; if (x > 0 && y > 0 && d.view().getUint32(q, true) > 8) out.push({ page, dpi: Math.min(x, y) }) } })
  }
  for (let i = 0; i < d.pageCount; i++) d.withPage(i, (p) => { for (let k = 0; k < d.m.FPDFPage_CountObjects(p); k++) walk(d.m.FPDFPage_GetObject(p, k), i, p) })
  return out
})
export async function preflight(env: Env, bytes: Uint8Array, profile: Profile): Promise<Report> {
  const images = profile === 'x' || profile === 'print' ? await resolutions(env, bytes) : []
  const lines = check(await load(env.m, bytes), profile, images)
  const bad = lines.filter((l) => l.state === 'bad').length
  return { title: `${NAMES[profile]}: ${bad ? `${bad} sorun` : 'sorun bulunmadı'}`, lines: [...lines.filter((l) => l.state === 'bad'), ...lines.filter((l) => l.state === 'info'), ...lines.filter((l) => l.state === 'ok')] }
}

const xml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '')
/** PDF/A'ya çevirir. Kurala uymayan sayfa görüntüye döner ve yazısı görünmez katman olarak kalır. */
const hidden = (a: PDFDict): boolean => ((a.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0) & (2 | 32)) !== 0
export async function toPdfA(env: Env, bytes: Uint8Array, part: 2 | 3): Promise<{ bytes: Uint8Array | null; pictures: number[]; dropped: string[]; lines: Lines }> {
  const { m, progress } = env
  progress('Belge inceleniyor', 5)
  const dropped: string[] = []
  let doc = await load(m, bytes)
  const media = doc.getPages().some((p) => annotations(p).some((a) => FORBIDDEN.has(plainName(a.lookup(N('Subtype'))))))
  const files = !!dict(doc.catalog, 'Names')?.lookup(N('EmbeddedFiles')) || doc.getPages().some((p) => annotations(p).some((a) => plainName(a.lookup(N('Subtype'))) === 'FileAttachment'))
  if (files && part === 2) throw new Error('Belgede ekli dosya var. Eklerin kalması için PDF/A-3 seç ya da önce ekleri çıkar.')
  const { usage, missing } = inspect(doc)
  if (doc.getPages().some((p) => annotations(p).some((x) => plainName(x.lookup(N('Subtype'))) !== 'Popup' && hidden(x)))) dropped.push('Gizli not ve alanlar')
  // Görünümü kaydedilmemiş dolu form alanı, yalnızca çizilirken oluşur; o sayfa da görüntüye çevrilir.
  const bareField = (a: PDFDict): boolean => {
    if (plainName(a.lookup(N('Subtype'))) !== 'Widget' || dict(a, 'AP')?.lookup(N('N')) || hidden(a)) return false
    for (let x: PDFDict | undefined = a, k = 0; x && k < 20; x = dict(x, 'Parent'), k++) if (x.has(N('V')) || x.has(N('MK'))) return true
    return false
  }
  const pictures = [...new Set([...doc.getPages().flatMap((p, i) => annotations(p).some(bareField) ? [i] : []), ...[...missing.values()].flat(), ...usage.flatMap((u, i) => u.colors.has('cmyk') || u.ps ? [i] : [])])].sort((a, b) => a - b)
  if (pictures.length) bytes = await using(m, bytes, '', async (d) => {
    const sheets: Sheet[] = []
    const all = words(d)
    for (const [n, i] of pictures.entries()) {
      progress(`${i + 1}. sayfa görüntüye çevriliyor`, 10 + 60 * n / pictures.length)
      const { width, height } = d.info().pages[i]
      sheets.push({ w: width, h: height, items: all.filter((w) => w.page === i && w.rect.w > 0.5 && w.rect.h > 0.5).map((w) => ({ kind: 'text', text: w.text, x: w.rect.x, y: w.rect.y + w.rect.h * 0.8, size: Math.max(1, w.rect.h * 0.85), hidden: true, width: w.rect.w })) })
      rasterize(d, i, 200)
    }
    await d.edit({ type: 'overlay', tag: 'yazi', under: false, pages: pictures.map((page, source) => ({ page, source })), pdf: await overlay(sheets) })
    return d.save(false)
  })
  progress('Kurallara uyduruluyor', 80)
  bytes = await sanitize(env, bytes, { meta: false, scripts: true, files: false, notes: false, links: false, forms: false })
  doc = await load(m, bytes)
  const { context: c, catalog } = doc
  if (media) dropped.push('Ses, video ve 3B içerik')
  for (const p of doc.getPages()) {
    const list = p.node.Annots()
    for (let i = (list?.size() ?? 0) - 1; i >= 0; i--) {
      const a = list!.lookup(i)
      if (!(a instanceof PDFDict)) { list!.remove(i); continue }
      const kind = plainName(a.lookup(N('Subtype')))
      if (kind !== 'Popup' && hidden(a)) { list!.remove(i); continue }
      const action = dict(a, 'A')
      if (action && ACTIONS.has(plainName(action.lookup(N('S'))))) a.delete(N('A'))
      const bare = !['Popup', 'Link'].includes(kind) && !dict(a, 'AP')?.lookup(N('N'))
      if (FORBIDDEN.has(kind) || (bare && kind !== 'Widget')) { if (bare && !FORBIDDEN.has(kind)) dropped.push(`${kind} türünde, görünümü olmayan not`); list!.remove(i); continue }
      if (bare) { a.set(N('AP'), c.obj({ N: c.register(c.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] })) })) }
      const look = dict(a, 'AP')
      look?.delete(N('D')); look?.delete(N('R'))
      const f = a.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0
      if (kind !== 'Popup') a.set(N('F'), c.obj((f | 4) & ~(1 | 2 | 32 | 256)))
    }
  }
  for (const [ref, o] of c.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue
    const f = o.dict.lookup(N('Filter'))
    if ((f instanceof PDFArray ? f.asArray().map(plainName) : [plainName(f)]).includes('LZWDecode')) {
      const plain = decoded(o)
      if (!plain.length && o.contents.length) continue // çözülemeyen akış bozulmasın; son denetim bildirir
      const parms = o.dict.lookup(N('DecodeParms'))
      const p = parms instanceof PDFArray ? parms.asArray().map((x) => c.lookup(x)).find((x) => x instanceof PDFDict && x.has(N('Predictor'))) : parms
      const data = p instanceof PDFDict ? unpredict(plain, p) : plain
      if (!data) continue
      const keep = Object.fromEntries(o.dict.entries().filter(([k]) => !['/Filter', '/DecodeParms', '/Length'].includes(k.toString())).map(([k, v]) => [k.decodeText(), v]))
      c.assign(ref, c.flateStream(data, keep as never))
    }
  }
  eachDict(doc, (d) => {
    for (const k of ['TR', 'HTP']) d.delete(N(k))
    if (d.has(N('TR2')) && plainName(d.lookup(N('TR2'))) !== 'Default') d.delete(N('TR2'))
    if (String(d.lookup(N('Interpolate'))) === 'true') d.set(N('Interpolate'), PDFBool.False)
    if (plainName(d.lookup(N('Subtype'))) === 'Image') { d.delete(N('Alternates')); d.delete(N('OPI')) }
  })
  const acro = dict(catalog, 'AcroForm')
  if (acro?.has(N('XFA'))) { acro.delete(N('XFA')); dropped.push('XFA form tanımı') }
  acro?.delete(N('NeedAppearances'))
  const oc = dict(catalog, 'OCProperties')
  for (const d of [dict(oc, 'D'), ...(oc?.lookupMaybe(N('Configs'), PDFArray)?.asArray().map((r) => c.lookup(r)) ?? [])]) if (d instanceof PDFDict) { d.delete(N('AS')); if (!d.has(N('Name'))) d.set(N('Name'), PDFHexString.fromText('Varsayılan')) }
  for (const k of ['Requirements', 'NeedsRendering']) catalog.delete(N(k))
  if (part === 3) attachFiles(doc)
  const icc = c.register(c.flateStream(srgb(), { N: 3 }))
  catalog.set(N('OutputIntents'), c.obj([{ Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'), RegistryName: PDFString.of('http://www.color.org'), Info: PDFString.of('sRGB IEC61966-2.1'), DestOutputProfile: icc }]))
  stamp(doc, part)
  // Son yazımı PDFium yapmaz: kimlik ve üst veri buradaki gibi kalmalı.
  const cleaned = await finish(m, doc)
  const last = await load(m, cleaned)
  const id = PDFHexString.of(createHash('md5').update(cleaned).digest('hex'))
  last.context.trailerInfo.ID = last.context.obj([id, id])
  const result = await last.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false })
  progress('Sonuç denetleniyor', 95)
  const lines = check(await load(m, result), 'a')
  return { bytes: lines.some((l) => l.state === 'bad') ? null : result, pictures, dropped: [...new Set(dropped)], lines }
}
function stamp(doc: PDFDocument, part: number): void {
  const c = doc.context
  const info = { title: doc.getTitle() ?? '', author: doc.getAuthor() ?? '', subject: doc.getSubject() ?? '', keywords: doc.getKeywords() ?? '', creator: doc.getCreator() ?? '' }
  const made = ((): Date => { try { const d = doc.getCreationDate(); return d && !Number.isNaN(d.getTime()) ? d : new Date() } catch { return new Date() } })()
  made.setMilliseconds(0)
  const now = new Date(); now.setMilliseconds(0)
  c.trailerInfo.Info = undefined
  if (info.title) doc.setTitle(info.title)
  if (info.author) doc.setAuthor(info.author)
  if (info.subject) doc.setSubject(info.subject)
  if (info.keywords) doc.setKeywords([info.keywords])
  if (info.creator) doc.setCreator(info.creator)
  doc.setProducer('MED-PDF'); doc.setCreationDate(made); doc.setModificationDate(now)
  const iso = (d: Date): string => d.toISOString().replace('.000Z', 'Z')
  const alt = (tag: string, v: string): string => v ? `<${tag}><rdf:Alt><rdf:li xml:lang="x-default">${xml(v)}</rdf:li></rdf:Alt></${tag}>` : ''
  const packet = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>${part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>
<dc:format>application/pdf</dc:format>${alt('dc:title', info.title)}${info.author ? `<dc:creator><rdf:Seq><rdf:li>${xml(info.author)}</rdf:li></rdf:Seq></dc:creator>` : ''}${alt('dc:description', info.subject)}
<pdf:Producer>MED-PDF</pdf:Producer>${info.keywords ? `<pdf:Keywords>${xml(info.keywords)}</pdf:Keywords>` : ''}
${info.creator ? `<xmp:CreatorTool>${xml(info.creator)}</xmp:CreatorTool>` : ''}<xmp:CreateDate>${iso(made)}</xmp:CreateDate><xmp:ModifyDate>${iso(now)}</xmp:ModifyDate>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`
  doc.catalog.set(N('Metadata'), c.register(c.stream(Buffer.from(packet, 'utf8'), { Type: 'Metadata', Subtype: 'XML' })))
}
/** PDF/A-3 her ek için tür ve belgeyle ilişki ister. */
function attachFiles(doc: PDFDocument): void {
  const c = doc.context
  const specs: PDFRef[] = []
  for (const [ref, o] of c.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict)) continue
    const ef = dict(o, 'EF')
    if (!ef) continue
    specs.push(ref)
    if (!o.has(N('AFRelationship'))) o.set(N('AFRelationship'), N('Unspecified'))
    const name = text(o.lookup(N('UF'))) || text(o.lookup(N('F'))) || 'ek'
    o.set(N('UF'), PDFHexString.fromText(name)); o.set(N('F'), PDFHexString.fromText(name))
    for (const [, r] of ef.entries()) { const s = c.lookup(r); if (s instanceof PDFStream) { if (!s.dict.has(N('Subtype'))) s.dict.set(N('Subtype'), N('application/octet-stream')); const p = dict(s.dict, 'Params') ?? (c.obj({}) as PDFDict); if (!p.has(N('ModDate'))) p.set(N('ModDate'), PDFString.fromDate(new Date())); s.dict.set(N('Params'), p) } }
  }
  if (specs.length) doc.catalog.set(N('AF'), c.obj(specs))
}
