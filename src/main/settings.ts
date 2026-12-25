import { readFile } from 'node:fs/promises'
import type { RecentFile, Settings, TrustedCert } from '../shared/types'
import { cleanRecipes } from '../shared/tools'
import { writeAtomic } from './files'

const MAX_RECENT = 12
export const DEFAULTS: Settings = { zoom: 'fit', layout: 'single', remember: true, reopen: false, author: '', autoUpdate: true, spelling: false, formMemory: false, favourites: [], toolRow: true, recipes: [], paper: 'normal', paperBack: '#fdf6e3', paperInk: '#22313a' }
const ZOOMS: unknown[] = ['fit', 'page', 1]
const PAPERS: unknown[] = ['normal', 'night', 'sepia', 'contrast', 'custom']
const LAYOUTS: unknown[] = ['single', 'double', 'cover']

/** Dosya elle değiştirilmiş ya da bozulmuş olabilir; tanınmayan her değerin yerine varsayılan gelir. */
export function cleanSettings(v: unknown): Settings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const hue = (v: unknown, d: string): string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d
  const flag = (k: 'remember' | 'reopen' | 'autoUpdate' | 'spelling' | 'formMemory' | 'toolRow'): boolean => typeof o[k] === 'boolean' ? o[k] : DEFAULTS[k]
  return {
    zoom: (ZOOMS.includes(o.zoom) ? o.zoom : DEFAULTS.zoom) as Settings['zoom'],
    layout: (LAYOUTS.includes(o.layout) ? o.layout : DEFAULTS.layout) as Settings['layout'],
    remember: flag('remember'), reopen: flag('reopen'), autoUpdate: flag('autoUpdate'), spelling: flag('spelling'), formMemory: flag('formMemory'),
    favourites: Array.isArray(o.favourites) ? [...new Set(o.favourites.filter((x): x is string => typeof x === 'string' && x.length < 40))].slice(0, 100) : [],
    toolRow: flag('toolRow'), recipes: cleanRecipes(o.recipes),
    paper: (PAPERS.includes(o.paper) ? o.paper : DEFAULTS.paper) as Settings['paper'],
    paperBack: hue(o.paperBack, DEFAULTS.paperBack), paperInk: hue(o.paperInk, DEFAULTS.paperInk),
    author: typeof o.author === 'string' ? o.author.replace(/\p{Cc}/gu, '').trim().slice(0, 80) : ''
  }
}
const cleanRecent = (v: unknown): RecentFile[] => (Array.isArray(v) ? v : [])
  .filter((r): r is RecentFile => typeof r?.path === 'string' && typeof r.name === 'string')
  .map((r) => ({ path: r.path, name: r.name, page: Number.isInteger(r.page) && r.page > 0 ? r.page : 0 })).slice(0, MAX_RECENT)

/** Tercihler, son dosyalar ve son oturum. Yazılamazsa uygulama çalışmayı sürdürür. */
export class SettingsStore {
  settings: Settings = { ...DEFAULTS }
  recent: RecentFile[] = []
  session: string[] = []
  /** Kullanıcının güvendiği sertifikalar. Pencere yalnızca adlarını görür; eklemek için ana süreçte onay gerekir. */
  trusted: (TrustedCert & { der: string })[] = []
  private writing: Promise<void> = Promise.resolve()
  private timer: NodeJS.Timeout | undefined

  constructor(private file: string) {}

  async load(): Promise<void> {
    try {
      const o = JSON.parse(await readFile(this.file, 'utf8')) as Record<string, unknown>
      this.settings = cleanSettings(o.settings)
      if (Array.isArray(o.trusted)) this.trusted = o.trusted.filter((t) => typeof t?.der === 'string' && typeof t.id === 'string' && typeof t.name === 'string')
      if (this.settings.remember) this.recent = cleanRecent(o.recent)
      if (this.settings.reopen && Array.isArray(o.session)) this.session = o.session.filter((p) => typeof p === 'string')
    } catch { /* ilk açılış ya da okunamayan dosya: varsayılanlarla başlanır */ }
  }

  set(v: unknown): Settings {
    this.settings = cleanSettings(v)
    if (!this.settings.remember) this.recent = []
    if (!this.settings.reopen) this.session = []
    void this.flush()
    return this.settings
  }
  opened(path: string, name: string): void {
    if (!this.settings.remember) return
    this.recent = [{ path, name, page: this.pageOf(path) }, ...this.recent.filter((r) => r.path !== path)].slice(0, MAX_RECENT)
    this.later()
  }
  pageOf(path: string): number { return this.recent.find((r) => r.path === path)?.page ?? 0 }
  setPage(path: string, page: number): void {
    const r = this.recent.find((x) => x.path === path)
    if (!r || r.page === page || !Number.isInteger(page) || page < 0) return
    r.page = page
    this.later()
  }
  setSession(paths: string[]): void { if (this.settings.reopen) { this.session = paths; this.later() } }
  clearRecent(): void { this.recent = []; void this.flush() }

  setTrusted(list: SettingsStore['trusted']): void { this.trusted = list; void this.flush() }

  private later(): void { this.timer ??= setTimeout(() => void this.flush(), 800) }
  /** Bekleyen değişiklikleri hemen diske yazar. */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    this.writing = this.writing.then(() => writeAtomic(this.file, Buffer.from(JSON.stringify({ settings: this.settings, recent: this.recent, session: this.session, trusted: this.trusted }))))
      .catch((e) => console.error('Tercihler yazılamadı', e))
    return this.writing
  }
}
