import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons'

export interface MenuItem { label: string; keys?: string; run?(): void; disabled?: boolean; checked?: boolean; /** Ötekilerden bağımsız açılıp kapanır. */ many?: boolean; items?: MenuList }
/** null, iki öğe arasındaki ayraçtır. */
export type MenuList = (MenuItem | null)[]

/** Sol üstteki Menü düğmesi. Ok tuşlarıyla gezilir; alt menü fareyle üstüne gelince de açılır. */
export function AppMenu({ list }: { list: MenuList }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    root.current!.querySelector<HTMLElement>('[role=menu] button:enabled')?.focus()
    const away = (e: PointerEvent): void => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const leave = (): void => setOpen(false)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('blur', leave)
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('blur', leave) }
  }, [open])
  const close = (): void => { setOpen(false); button.current?.focus() }
  return (
    <div className="app-menu" ref={root}>
      <button ref={button} className="menu-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="menu" />Menü</button>
      {open && <Menu name="Menü" list={list} onDone={close} onBack={close} />}
    </div>
  )
}

export function Menu({ name, list, onDone, onBack }: { name: string; list: MenuList; onDone(): void; onBack(): void }) {
  const [sub, setSub] = useState<number | null>(null)
  const [byKey, setByKey] = useState(false)
  const el = useRef<HTMLDivElement>(null)
  const own = (): HTMLButtonElement[] => [...el.current!.querySelectorAll<HTMLButtonElement>(':scope > div > button:enabled')]
  useEffect(() => { if (byKey && sub !== null) el.current!.querySelector<HTMLElement>('[role=menu] button:enabled')?.focus() }, [sub, byKey])
  const key = (e: React.KeyboardEvent): void => {
    const all = own()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const go = (i: number): void => all[(i + all.length) % all.length]?.focus()
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'ArrowRight' && all[at]?.hasAttribute('aria-haspopup')) { setByKey(true); setSub(Number(all[at].dataset.i)) }
    else if (e.key === 'ArrowLeft' || e.key === 'Escape') onBack()
    else if (e.key === 'Tab') onDone()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div className="menu" role="menu" aria-label={name} ref={el} onKeyDown={key}>
      {list.map((m, i) => m === null ? <hr key={i} /> : (
        <div key={i} onPointerEnter={() => { setByKey(false); setSub(m.items && !m.disabled ? i : null) }}>
          <button role={m.checked === undefined ? 'menuitem' : m.many ? 'menuitemcheckbox' : 'menuitemradio'} aria-checked={m.checked} data-i={i} disabled={m.disabled} title={m.items ? undefined : m.label}
            aria-haspopup={m.items && 'menu'} aria-expanded={m.items && sub === i}
            onClick={(e) => { if (m.items) { setByKey(e.detail === 0); setSub(i) } else { onDone(); m.run?.() } }}>
            <span className="menu-mark">{m.checked && <Icon name="check" />}</span>
            <span className="menu-label">{m.label}</span>
            {m.items ? <Icon name="right" /> : m.keys && <kbd>{m.keys}</kbd>}
          </button>
          {m.items && sub === i && <Menu name={m.label} list={m.items} onDone={onDone}
            onBack={() => { setSub(null); el.current!.querySelector<HTMLElement>(`:scope > div > [data-i="${i}"]`)?.focus() }} />}
        </div>
      ))}
    </div>
  )
}
