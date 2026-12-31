import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'

export function Modal({ onClose, className = '', alert, children }: { onClose(): void; className?: string; alert?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  // Sökülmeden önce kapatılır ki odak, pencereyi açan düğmeye dönsün.
  useLayoutEffect(() => {
    const d = ref.current!
    const h = d.querySelector('h2')
    if (h) { h.id ||= id; d.setAttribute('aria-labelledby', h.id) }
    // Onay sorusunda ekran okuyucu açıklamayı da kendiliğinden okur.
    const p = alert && d.querySelector('p')
    if (p) { p.id ||= `${id}-p`; d.setAttribute('role', 'alertdialog'); d.setAttribute('aria-describedby', p.id) }
    d.showModal()
    return () => d.close()
  }, [])
  return <dialog ref={ref} className={`modal ${className}`} onCancel={(e) => { e.preventDefault(); onClose() }}>{children}</dialog>
}
