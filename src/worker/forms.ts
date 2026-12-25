/** Belgeye form alanı ekler ve siler. Hesaplar, öteki PDF programlarının da bildiği AFSimple_Calculate kalıbıyla yazılır. */
import * as fontkit from '@cantoo/fontkit'
import { degrees, PDFArray, PDFDict, PDFHexString, PDFName, rgb, TextAlignment, type PDFField, type PDFPage } from '@cantoo/pdf-lib'
import regular from '../engine/fonts/Arimo-Regular.ttf?inline'
import type { Rect } from '../shared/types'
import { finish, load, type Env } from './jobs'

export interface NewField {
  kind: 'text' | 'checkbox' | 'radio' | 'combo' | 'list'
  name: string; label: string; options: string[]; value: string
  required: boolean; readOnly: boolean; multiline: boolean; max: number; size: number; align: 'left' | 'center' | 'right'
  calc: '' | 'SUM' | 'PRD' | 'AVG' | 'MIN' | 'MAX'; of: string[]; digits: number
}
/** Ekranda görünen dikdörtgeni sayfanın döndürülmemiş koordinatına çevirir. */
function place(page: PDFPage, r: Rect): { x: number; y: number; width: number; height: number; turn: number } {
  const turn = ((page.getRotation().angle % 360) + 360) % 360
  const b = page.getCropBox()
  if (turn === 90) return { x: b.x + r.y, y: b.y + r.x, width: r.w, height: r.h, turn }
  if (turn === 180) return { x: b.x + b.width - r.x - r.w, y: b.y + r.y, width: r.w, height: r.h, turn }
  if (turn === 270) return { x: b.x + b.width - r.y - r.h, y: b.y + b.height - r.x - r.w, width: r.w, height: r.h, turn }
  return { x: b.x + r.x, y: b.y + b.height - r.y - r.h, width: r.w, height: r.h, turn }
}

export async function addField({ m }: Env, bytes: Uint8Array, index: number, rect: Rect, f: NewField): Promise<Uint8Array> {
  const doc = await load(m, bytes)
  doc.registerFontkit(fontkit as never)
  const page = doc.getPage(index)
  const form = doc.getForm()
  const names = new Set(form.getFields().map((x) => x.getName()))
  const same = f.kind === 'radio' ? form.getFields().find((x) => x.getName() === f.name) : undefined
  if (names.has(f.name) && !same) throw new Error('Bu adla bir alan zaten var. Başka bir ad yaz.')
  if (same && same.constructor.name !== form.getFields().find((x) => x.getName() === f.name)?.constructor.name) throw new Error('Bu adla bir alan zaten var.')
  if (/^\.|\.$|\.\./.test(f.name)) throw new Error('Alan adı nokta ile başlayamaz ya da bitemez.')
  if ([...names].some((n) => n.startsWith(`${f.name}.`) || f.name.startsWith(`${n}.`))) throw new Error('Bu ad, var olan bir alan grubunun adıyla çakışıyor.')
  const missing = f.of.filter((n) => !names.has(n))
  if (f.calc && (!f.of.length || missing.length)) throw new Error(f.of.length ? `Bu alanlar formda yok: ${missing.join(', ')}` : 'Hesaba girecek alanların adını yaz.')
  const { turn, ...at } = place(page, rect)
  // Yan sayfada pdf-lib en ve boyu, döndürme açısıyla birlikte kendisi çevirir.
  const spot = turn === 90 ? { ...at, x: at.x + at.height } : turn === 270 ? { ...at, y: at.y + at.width } : turn === 180 ? { ...at, x: at.x + at.width, y: at.y + at.height } : at
  const font = await doc.embedFont(Buffer.from(regular.split(',')[1], 'base64'), { subset: false })
  const look = { ...spot, rotate: degrees(turn), borderWidth: 1, borderColor: rgb(0.35, 0.42, 0.38), backgroundColor: rgb(1, 1, 1), textColor: rgb(0, 0, 0) }
  let made: PDFField
  if (f.kind === 'text') {
    const t = form.createTextField(f.name)
    if (f.multiline) t.enableMultiline()
    if (f.max > 0) t.setMaxLength(f.max)
    t.setAlignment({ left: TextAlignment.Left, center: TextAlignment.Center, right: TextAlignment.Right }[f.align])
    t.addToPage(page, { ...look, font })
    if (f.size > 0) t.setFontSize(f.size)
    if (f.value && !f.calc) t.setText(f.value)
    t.updateAppearances(font)
    made = t
  } else if (f.kind === 'checkbox') { const c = form.createCheckBox(f.name); c.addToPage(page, look); if (/^(evet|1|x)$/i.test(f.value)) c.check(); made = c }
  else if (f.kind === 'radio') {
    const g = same ? form.getRadioGroup(f.name) : form.createRadioGroup(f.name)
    if (!f.value) throw new Error('Bu seçeneğin değerini yaz.')
    if (g.getOptions().includes(f.value)) throw new Error('Bu gruptaki bir seçenek zaten bu değeri taşıyor.')
    g.addOptionToPage(f.value, page, look)
    made = g
  } else {
    if (!f.options.length) throw new Error('Seçenekleri yaz; her satıra bir tane.')
    const c = f.kind === 'combo' ? form.createDropdown(f.name) : form.createOptionList(f.name)
    c.addOptions(f.options)
    if (f.value) { if (!f.options.includes(f.value)) throw new Error('İlk değer, seçeneklerden biri olmalı.'); c.select(f.value) }
    c.addToPage(page, { ...look, font })
    c.updateAppearances(font)
    made = c
  }
  if (f.required) made.enableRequired()
  if (f.readOnly || f.calc) made.enableReadOnly()
  const d = made.acroField.dict
  if (f.label) d.set(PDFName.of('TU'), PDFHexString.fromText(f.label))
  if (f.calc) {
    const js = (s: string): PDFDict => doc.context.obj({ S: 'JavaScript', JS: PDFHexString.fromText(s) }) as PDFDict
    d.set(PDFName.of('AA'), doc.context.obj({ C: js(`AFSimple_Calculate("${f.calc}", new Array(${f.of.map((n) => JSON.stringify(n)).join(', ')}));`), F: js(`AFNumber_Format(${f.digits}, 2, 0, 0, "", true);`), K: js(`AFNumber_Keystroke(${f.digits}, 2, 0, 0, "", true);`) }))
    const acro = form.acroForm.dict
    const order = acro.lookupMaybe(PDFName.of('CO'), PDFArray) ?? doc.context.obj([])
    order.push(made.ref)
    acro.set(PDFName.of('CO'), order)
  }
  return finish(m, doc)
}

export async function removeField({ m }: Env, bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const doc = await load(m, bytes)
  const form = doc.getForm()
  const f = form.getFields().find((x) => x.getName() === name)
  if (!f) throw new Error('Alan bulunamadı.')
  const order = form.acroForm.dict.lookupMaybe(PDFName.of('CO'), PDFArray)
  for (let i = (order?.size() ?? 0) - 1; i >= 0; i--) if (order!.get(i) === f.ref) order!.remove(i)
  form.removeField(f)
  return finish(m, doc)
}
