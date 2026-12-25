/** Düzenlemede seçilebilen yazı tipleri. Bilgisayarda bulunan yaygın tipler kullanılır; bulunmazsa uygulamanın kendi yazı tipi vardır. */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FONTS } from './appearance'
import { embeddable, glyphs, tables } from './subset'

const DIRS = process.platform === 'win32' ? [join(process.env.WINDIR ?? 'C:/Windows', 'Fonts')]
  : process.platform === 'darwin' ? ['/System/Library/Fonts/Supplemental', '/Library/Fonts', join(homedir(), 'Library/Fonts')]
    : ['/usr/share/fonts/truetype/liberation', '/usr/share/fonts/truetype/msttcorefonts', '/usr/share/fonts/liberation', '/usr/share/fonts/truetype/crosextra']
/** Düz, kalın, eğik, kalın eğik. */
const FILES: Record<string, string[][]> = {
  Arial: [['arial.ttf', 'arialbd.ttf', 'ariali.ttf', 'arialbi.ttf'], ['Arial.ttf', 'Arial Bold.ttf', 'Arial Italic.ttf', 'Arial Bold Italic.ttf'], ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-BoldItalic.ttf']],
  'Times New Roman': [['times.ttf', 'timesbd.ttf', 'timesi.ttf', 'timesbi.ttf'], ['Times New Roman.ttf', 'Times New Roman Bold.ttf', 'Times New Roman Italic.ttf', 'Times New Roman Bold Italic.ttf'], ['LiberationSerif-Regular.ttf', 'LiberationSerif-Bold.ttf', 'LiberationSerif-Italic.ttf', 'LiberationSerif-BoldItalic.ttf']],
  Calibri: [['calibri.ttf', 'calibrib.ttf', 'calibrii.ttf', 'calibriz.ttf'], ['Carlito-Regular.ttf', 'Carlito-Bold.ttf', 'Carlito-Italic.ttf', 'Carlito-BoldItalic.ttf']],
  'Courier New': [['cour.ttf', 'courbd.ttf', 'couri.ttf', 'courbi.ttf'], ['Courier New.ttf', 'Courier New Bold.ttf', 'Courier New Italic.ttf', 'Courier New Bold Italic.ttf'], ['LiberationMono-Regular.ttf', 'LiberationMono-Bold.ttf', 'LiberationMono-Italic.ttf', 'LiberationMono-BoldItalic.ttf']],
  Verdana: [['verdana.ttf', 'verdanab.ttf', 'verdanai.ttf', 'verdanaz.ttf'], ['Verdana.ttf', 'Verdana Bold.ttf', 'Verdana Italic.ttf', 'Verdana Bold Italic.ttf']],
  Tahoma: [['tahoma.ttf', 'tahomabd.ttf', '', ''], ['Tahoma.ttf', 'Tahoma Bold.ttf', '', '']],
  Georgia: [['georgia.ttf', 'georgiab.ttf', 'georgiai.ttf', 'georgiaz.ttf'], ['Georgia.ttf', 'Georgia Bold.ttf', 'Georgia Italic.ttf', 'Georgia Bold Italic.ttf']],
  'Segoe UI': [['segoeui.ttf', 'segoeuib.ttf', 'segoeuii.ttf', 'segoeuiz.ttf']],
  'Trebuchet MS': [['trebuc.ttf', 'trebucbd.ttf', 'trebucit.ttf', 'trebucbi.ttf'], ['Trebuchet MS.ttf', 'Trebuchet MS Bold.ttf', 'Trebuchet MS Italic.ttf', 'Trebuchet MS Bold Italic.ttf']]
}
export const OWN = 'Arimo'
const pathOf = (family: string, k: number): string | null => {
  for (const set of FILES[family] ?? []) for (const dir of DIRS) if (set[k] && existsSync(join(dir, set[0])) && existsSync(join(dir, set[k]))) return join(dir, set[k])
  return null
}
let list: string[] | undefined
export const families = (): string[] => list ??= [...Object.keys(FILES).filter((f) => pathOf(f, 0)), OWN]

export interface Face { bytes: Buffer; has(c: number): boolean; /** Dosyası olmayan eğik yazı, harfleri yatırarak yapılır. */ slant: boolean }
const faces = new Map<string, Face>()
export function face(family: string, bold: boolean, italic: boolean): Face {
  const key = `${family} ${bold} ${italic}`
  const known = faces.get(key)
  if (known) return known
  const make = (bytes: Buffer, slant: boolean): Face => { const g = glyphs(bytes); return { bytes, slant, has: (c) => c <= 0xffff && g(c) > 0 } }
  let out: Face | null = null
  for (const [k, slant] of [[(bold ? 1 : 0) + (italic ? 2 : 0), false], [bold ? 1 : 0, italic]] as [number, boolean][]) {
    const p = pathOf(family, k)
    if (!p) continue
    try { const b = readFileSync(p); if (tables(b) && embeddable(b)) { out = make(b, slant); break } } catch { /* okunamayan dosya yok sayılır */ }
  }
  out ??= make(bold ? FONTS.bold() : FONTS.regular(), italic)
  faces.set(key, out)
  return out
}
/** Belgedeki yazı tipinin yerine en yakın duran aile. */
export function nearest(name: string, flags: number): string {
  const n = name.toLowerCase().replace(/[^a-z]/g, '')
  const have = families()
  const want = /courier|mono|consol/.test(n) || flags & 1 ? 'Courier New' : /calibri|carlito/.test(n) ? 'Calibri' : /verdana|dejavu/.test(n) ? 'Verdana' : /tahoma/.test(n) ? 'Tahoma' : /segoe/.test(n) ? 'Segoe UI' : /trebuc/.test(n) ? 'Trebuchet MS'
    : /georgia/.test(n) ? 'Georgia' : /arial|helvet|sans|arimo|nimbussan|roboto|inter/.test(n) ? 'Arial' : /times|serif|roman|garamond|cambria|minion|palatino|cmr|lmroman/.test(n) || flags & 2 ? 'Times New Roman' : 'Arial'
  return have.includes(want) ? want : have.includes('Arial') ? 'Arial' : OWN
}
