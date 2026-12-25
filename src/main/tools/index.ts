import { TOOLS, visible, type ToolResult } from '../../shared/tools'
import type { Context, Handler } from './context'
import { commentTools } from './comments'
import { automationTools, batch } from './automation'
import { standardTools } from './standards'
import { extraTools } from './extra'
import { formTools } from './forms'
import { convertTools } from './convert'
import { pageTools } from './pages'
import { scanTools } from './scan'

const HANDLERS: Record<string, Handler> = { ...pageTools, ...convertTools, ...scanTools, ...commentTools, ...formTools, ...automationTools, ...standardTools, ...extraTools, batch: (c) => batch(c, runTool) }

export async function runTool(id: string, c: Context): Promise<ToolResult | null> {
  const spec = TOOLS.find((t) => t.id === id)
  if (!spec || !Object.hasOwn(HANDLERS, id)) throw new Error('Geçersiz araç.')
  if (!spec.free) void c.doc
  for (const f of spec.fields ?? []) {
    if (!visible(f, c.v)) continue
    const v = c.v[f.key]
    if (f.required && (v === undefined || (Array.isArray(v) ? !v.length : !String(v).trim()))) throw new Error(`“${f.label}” boş bırakılamaz.`)
    if (f.kind === 'number') { const n = c.num(f.key); if (n < (f.min ?? -Infinity) || n > (f.max ?? Infinity)) throw new Error(`“${f.label}” ${f.min} ile ${f.max} arasında olmalı.`) }
  }
  return HANDLERS[id](c)
}
export const handled = (): string[] => Object.keys(HANDLERS)
