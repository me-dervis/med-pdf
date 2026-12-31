import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Layer, PageFacts } from '../shared/measure'
import type { FindOptions } from '../shared/match'
import type { ToolCall, ToolResult } from '../shared/tools'
import type { Attachment, Bitmap, Card, CertInfo, DocState, EditPage, Edit, NoteItem, OpenResult, PageLink, PageMarks, ReadBlock, TextLine, Properties, RecentFile, RecoveryItem, RevocationMode, SearchHit, Settings, SignatureReport, SignRequest, TrustedCert, TextRun, UpdateState } from '../shared/types'

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const r = (await ipcRenderer.invoke(channel, ...args)) as { value?: T; error?: string }
  if (r.error !== undefined) throw new Error(r.error)
  return r.value as T
}
function on<T>(channel: string, fn: (v: T) => void): () => void {
  const h = (_e: unknown, v: T): void => fn(v)
  ipcRenderer.on(channel, h)
  return () => { ipcRenderer.removeListener(channel, h) }
}
export interface Startup { version: string; platform: string; docs: OpenResult[]; paths: string[]; recovery: RecoveryItem[]; update: UpdateState; settings: Settings; recent: RecentFile[] }

const api = {
  ready: () => call<Startup>('ready'),
  openDialog: () => call<OpenResult[]>('open:dialog'),
  openPaths: (p: string[]) => call<OpenResult[]>('open:paths', p),
  openFiles: (f: File[]) => call<OpenResult[]>('open:paths', f.map((x) => webUtils.getPathForFile(x))),
  unlock: (token: string, pw: string) => call<OpenResult>('open:password', token, pw),
  cancelUnlock: (token: string) => call<void>('open:cancel', token),
  recover: (id: string) => call<OpenResult>('recovery:open', id),
  discardRecovery: (id: string) => call<void>('recovery:discard', id),
  close: (id: string) => call<boolean>('doc:close', id),
  save: (id: string, as = false) => call<DocState | null>('doc:save', id, as),
  undo: (id: string) => call<DocState>('doc:undo', id),
  redo: (id: string) => call<DocState>('doc:redo', id),
  properties: (id: string) => call<Properties & { size: number }>('doc:properties', id),
  savePage: (id: string, page: number) => call<void>('doc:page', id, page),
  setSettings: (s: Settings) => call<Settings>('settings:set', s),
  clearRecent: () => call<void>('recent:clear'),
  fullScreen: (on: boolean) => call<void>('window:fullScreen', on),
  quit: () => call<void>('window:quit'),
  setTheme: (t: 'dark' | 'light') => call<void>('window:theme', t),
  onRecent: (fn: (r: RecentFile[]) => void) => on('recent', fn),
  print: (id: string) => call<void>('doc:print', id),
  render: (id: string, page: number, scale: number, crisp = false) => call<Bitmap>('doc:render', id, page, scale, crisp),
  text: (id: string, page: number) => call<TextRun[]>('doc:text', id, page),
  marks: (id: string, page: number) => call<PageMarks>('doc:marks', id, page),
  notes: (id: string) => call<NoteItem[]>('doc:notes', id),
  search: (id: string, q: string, o: FindOptions) => call<SearchHit[]>('doc:search', id, q, o),
  pageAttachments: (id: string) => call<Attachment[]>('doc:pageAttachments', id),
  edit: (id: string, e: Edit) => call<DocState | null>('doc:edit', id, e),
  insert: (id: string, at: number) => call<DocState | null>('doc:insert', id, at),
  addAttachment: (id: string) => call<DocState | null>('attachment:add', id),
  openAttachment: (id: string, key: string) => call<OpenResult | null>('attachment:open', id, key),
  saveAttachment: (id: string, key: string) => call<boolean>('attachment:save', id, key),
  findCards: () => call<{ drivers: number; cards: Card[] }>('sign:cards'),
  pickCertificate: () => call<{ token: string; name: string } | null>('sign:pickFile'),
  certificateInfo: (token: string, password: string) => call<CertInfo>('sign:fileInfo', token, password),
  sign: (id: string, r: SignRequest) => call<{ state: DocState; longTerm: boolean }>('doc:sign', id, r),
  saveSigned: (id: string) => call<DocState | null>('doc:saveSigned', id),
  signatures: (id: string, mode: RevocationMode) => call<SignatureReport[]>('doc:signatures', id, mode),
  tool: (id: string, doc: string | null, c: ToolCall) => call<ToolResult | null>('tool:run', id, doc, c),
  cancelTool: () => call<void>('tool:cancel'),
  pickFiles: (types: string[], many: boolean) => call<string[]>('tool:files', types, many),
  onProgress: (fn: (p: { text: string; percent: number }) => void) => on('tool:progress', fn),
  links: (id: string, page: number) => call<PageLink[]>('doc:links', id, page),
  media: (id: string, take?: number) => call<{ page: number; name: string; type: string; size: number; data?: Uint8Array }[]>('doc:media', id, take),
  drawing: (id: string) => call<{ layers: Layer[]; pages: PageFacts[] }>('doc:drawing', id),
  editPage: (id: string, page: number) => call<EditPage>('doc:editPage', id, page),
  lineAt: (id: string, page: number, x: number, y: number) => call<TextLine | null>('doc:lineAt', id, page, x, y),
  reading: (id: string, page: number) => call<ReadBlock[]>('doc:reading', id, page),
  openLink: (uri: string) => call<void>('link:open', uri),
  trusted: () => call<TrustedCert[]>('trust:list'),
  addTrusted: () => call<TrustedCert[]>('trust:add'),
  removeTrusted: (id: string) => call<TrustedCert[]>('trust:remove', id),
  checkUpdate: () => call<UpdateState>('update:check'),
  installUpdate: () => call<boolean>('update:install'),
  updatePage: () => call<boolean>('update:page'),
  onUpdate: (fn: (s: UpdateState) => void) => on('update:state', fn),
  onCommand: (fn: (c: string) => void) => on('command', fn),
  onOpenPaths: (fn: (p: string[]) => void) => on('open-paths', fn),
  onLeaving: (fn: () => Promise<boolean>): void => { on('leaving', fn) }
}
export type Api = typeof api
contextBridge.exposeInMainWorld('medpdf', api)
