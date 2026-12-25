import { useMemo } from 'react'
import { GROUPS, TOOLS, type ToolSpec } from '../shared/tools'
import { Icon, type IconName } from './icons'

const plain = (s: string): string => s.toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i')
const INDEX = TOOLS.map((t) => ({ t, text: plain(`${t.name} ${t.hint} ${t.group}`) }))
export const findTools = (q: string): ToolSpec[] => { const w = plain(q.trim()); return INDEX.filter((x) => x.text.includes(w)).map((x) => x.t) }

/** Araç ailesinin rengi yalnızca simgede görünür. */
const FAMILY: Record<string, string> = {
  Sayfalar: 'green', 'İçerik ekleme': 'violet', Koruma: 'brick', Dosya: 'gray', Dönüştürme: 'blue', Tarama: 'amber', Okuma: 'blue', Yorumlar: 'amber',
  'Düzenleme ve form': 'violet', Ölçme: 'gray', 'Karşılaştırma ve toplu işlem': 'green', 'Baskı ve standartlar': 'gray'
}
const ICONS: Record<string, IconName> = {
  blank: 'pageAdd', extract: 'extract', split: 'split', merge: 'merge', cropRect: 'crop', cropMargins: 'margins', nup: 'nup', resize: 'resize', dropBlank: 'pageDrop', onePage: 'longPage', booklet: 'book',
  overlayPdf: 'overlay', recolor: 'drop', headfoot: 'headfoot', bates: 'hash', watermark: 'watermark', background: 'hatch', removeDecor: 'eraser', image: 'image', link: 'link', autoLinks: 'link', unlink: 'unlink', dests: 'target', addDest: 'pin',
  dropSignatures: 'sign', protect: 'lock', unprotect: 'unlock', redactRect: 'redact', redactText: 'redact', sanitize: 'shield', scripts: 'code', dropScripts: 'code',
  fullInfo: 'info', repair: 'wrench', autoName: 'tag', shrink: 'shrink', meta: 'edit', flatten: 'layers', mail: 'mail', folderSearch: 'folderSearch', clearIndex: 'trash', media: 'play',
  imagesToPdf: 'image', clipboard: 'clipboard', export: 'fileOut', exportImages: 'pictures', extractImages: 'pictures', fromFile: 'fileIn', fromWeb: 'globe',
  splitPhotos: 'pictures', ocr: 'ocr', scanEdit: 'editText', scan: 'scanner', cleanScan: 'pageCheck',
  speak: 'speaker', reflow: 'lines', autoScroll: 'scroll', lens: 'search', zoomArea: 'zoomArea', turnView: 'rotateRight', split2: 'columns',
  dropNotes: 'noteDrop', snapshot: 'camera', noteSummary: 'outline', exportNotes: 'upload', importNotes: 'download',
  dropImages: 'imageDrop', unlockForm: 'unlock', editText: 'textBox', removeObject: 'imageDrop', moveObject: 'move', addField: 'field', removeField: 'eraser', barcode: 'barcode', xfa: 'download', exportForm: 'upload', importForm: 'download',
  edit: 'editText', sign: 'sign', measure: 'ruler', rulers: 'grid', layers: 'layers', compare: 'compare', batch: 'stack', preflight: 'shield', pdfa: 'archive', proof: 'drop', pageBox: 'pageBox'
}
export const ToolIcon = ({ tool }: { tool: ToolSpec }) => <span className={`tool-icon ${FAMILY[tool.group] ?? 'gray'}`}><Icon name={ICONS[tool.id] ?? 'tools'} /></span>

export function ToolGrid({ list, favourites, onPick, onFavourite, hints = false, mine = true }: {
  list: ToolSpec[]; favourites: string[]; onPick(t: ToolSpec): void; onFavourite(id: string): void; hints?: boolean; mine?: boolean
}) {
  const groups = useMemo(() => {
    const all: [string, ToolSpec[]][] = GROUPS.map((g) => [g, list.filter((t) => t.group === g)])
    if (mine) all.unshift(['Sık kullanılanlar', list.filter((t) => favourites.includes(t.id))])
    return all.filter(([, l]) => l.length)
  }, [list, favourites, mine])
  return groups.map(([name, tools]) => (
    <section key={name} className={hints ? 'tool-group hinted' : 'tool-group'}><h3>{name}</h3><ul>{tools.map((t) => (
      <li key={t.id}>
        <button type="button" className="tool-card" title={hints ? undefined : t.hint} onClick={() => onPick(t)}><ToolIcon tool={t} /><span><strong>{t.name}</strong>{hints && <small>{t.hint}</small>}</span></button>
        <button type="button" className="star" aria-pressed={favourites.includes(t.id)} aria-label={`${t.name}: sık kullanılanlar`} title="Sık kullanılanlara ekle ya da çıkar" onClick={() => onFavourite(t.id)}><Icon name="star" /></button>
      </li>
    ))}</ul></section>
  ))
}
