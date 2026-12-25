import type { Field, PageMarks } from '../../shared/types'
import { bars } from '../../shared/barcode'
import type { Handler } from './context'
import { decorate } from './pages'

const list = (s: string): string[] => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
export const formTools: Record<string, Handler> = {
  async editText(c) {
    const { x, y } = c.rect
    return c.edit({ type: 'replaceText', page: c.page, x, y, text: c.str('text'), size: c.num('size'), color: c.color(), fit: c.on('fit') }, c.str('text').trim() ? 'Yazı değiştirildi' : 'Yazı silindi')
  },
  async removeObject(c) { return c.edit({ type: 'removeAt', page: c.page, x: c.rect.x, y: c.rect.y, only: c.str('only') as 'any' | 'image' }, 'Silindi') },
  async moveObject(c) {
    const mm = 72 / 25.4
    return c.edit({ type: 'moveAt', page: c.page, x: c.rect.x, y: c.rect.y, dx: c.num('dx') * mm, dy: c.num('dy') * mm, scale: c.num('scale') / 100, angle: c.num('angle') }, 'Nesne değiştirildi')
  },
  async addField(c) {
    const kind = c.str('kind')
    return c.replace(() => c.work('addField', c.plain(), c.page, c.rect, {
      kind, name: c.str('name').trim(), label: c.str('label').trim(), options: list(c.str('options')), value: (kind === 'radio' ? c.str('choice') : c.str('value')).trim(), required: c.on('required'), readOnly: c.on('readOnly'), multiline: c.on('multiline'),
      max: Number(c.v.max) || 0, size: Number(c.v.size) || 0, align: c.str('align'), calc: kind === 'text' ? c.str('calc') : '', of: c.str('of').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean), digits: Number(c.v.digits) || 0
    }), 'Alan eklendi')
  },
  async removeField(c) {
    const { fields } = await c.doc.engine.call<PageMarks>('marks', c.page)
    const { x, y } = c.rect
    const f = fields.findLast((q: Field) => x >= q.rect.x && x <= q.rect.x + q.rect.w && y >= q.rect.y && y <= q.rect.y + q.rect.h)
    if (!f) throw new Error('Burada form alanı yok.')
    return c.replace(() => c.work('removeField', c.plain(), f.name), `“${f.name}” alanı silindi`)
  },
  /** Katman panelinden çağrılır; seçim, belgedeki sırayla 1 ve 0'dır. */
  async layers(c) { const on = [...c.str('on')].map((x) => x === '1'); return c.replace(() => c.work('setLayers', c.plain(), on)) },
  async barcode(c) {
    let text = c.str('text')
    if (c.str('from') === 'form') {
      const v = (await c.work<{ name: string; value: string | string[] }[]>('formValues', c.plain())).map((f) => `${f.name}=${[f.value].flat().join(',')}`)
      if (!v.length) throw new Error('Bu belgede form alanı yok.')
      text = v.join('\n')
    } else if (!text.trim()) throw new Error('Barkoda yazılacak metni yaz.')
    const { rect } = c
    return c.edit(await decorate(c, 'barcode', [c.page], false, () => [{ kind: 'box', rect, color: [255, 255, 255] }, ...bars(c.str('kind') as 'qr' | 'code128', text, rect).map((r) => ({ kind: 'box' as const, rect: r, color: [0, 0, 0] as [number, number, number] }))]), 'Barkod eklendi')
  }
}
