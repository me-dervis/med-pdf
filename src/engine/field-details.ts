import { PDFDocument, PDFName, PDFNumber, PDFTextField } from '@cantoo/pdf-lib'

/** PDFium'un vermediği alan bilgileri: ada göre en çok karakter sayısı ve hizalama, nesne numarasına göre alanın kendi dönüşü. */
export interface FieldDetails { limits: Map<string, number>; aligns: Map<string, number>; turns: Map<number, number> }
/** Daha büyük dosyalarda ikinci bir okuma kullanıcıyı bekletir; o zaman bu bilgiler olmadan devam edilir. */
const MAX_BYTES = 60_000_000

export async function readDetails(bytes: Uint8Array, password: string): Promise<FieldDetails> {
  const out: FieldDetails = { limits: new Map(), aligns: new Map(), turns: new Map() }
  if (bytes.length > MAX_BYTES) return out
  try {
    const doc = await PDFDocument.load(bytes, { password, updateMetadata: false })
    for (const f of doc.getForm().getFields()) {
      const max = f instanceof PDFTextField ? f.getMaxLength() : undefined
      if (max) out.limits.set(f.getName(), max)
      // Hizalama üst kayıtta ya da formun genelinde yazılı olabilir.
      const align = f.acroField.getInheritableAttribute(PDFName.of('Q')) ?? doc.getForm().acroForm.dict.lookup(PDFName.of('Q'))
      if (align instanceof PDFNumber && align.asNumber()) out.aligns.set(f.getName(), align.asNumber())
      for (const w of f.acroField.getWidgets()) {
        const ref = doc.context.getObjectRef(w.dict)
        const turn = w.getAppearanceCharacteristics()?.getRotation()
        if (ref && turn) out.turns.set(ref.objectNumber, ((turn % 360) + 360) % 360)
      }
    }
  } catch (e) {
    // Bunlar yalnızca yazarken yardımcı olur; okunamamaları formu doldurmaya engel değildir.
    console.warn('Alan ayrıntıları okunamadı:', e instanceof Error ? e.message : e)
  }
  return out
}
