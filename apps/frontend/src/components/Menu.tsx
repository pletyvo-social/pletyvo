import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Icon, type IconName } from './Icon'
import styles from './Menu.module.css'

export type MenuItem = { id: string; label: string; icon: IconName; onSelect: () => void }

type Props = {
  items: MenuItem[]
  /** Names the button for screen readers. */
  label: string
  /** What the button shows; "⋯" by default. */
  trigger?: ReactNode
  buttonClassName?: string
}

/** The least room kept between an open list and the window's edge. */
const EDGE = 8

/** A button that opens a list of actions. Arrow keys move, Escape closes. */
export function Menu({ items, label, trigger, buttonClassName }: Props) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const menuId = useId()
  // The list hangs left from the button; near the left edge it hangs right instead.
  const [alignStart, setAlignStart] = useState(false)

  useLayoutEffect(() => {
    if (!open) return
    const left = list.current?.getBoundingClientRect().left ?? 0
    if (left < EDGE) setAlignStart(true)
    return () => setAlignStart(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  function close() {
    setOpen(false)
    button.current?.focus()
  }

  function keys(e: KeyboardEvent) {
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      all[(at + step + all.length) % all.length]?.focus()
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div ref={root} className={styles.root} onKeyDown={open ? keys : undefined}>
      <button
        ref={button}
        type="button"
        className={buttonClassName ?? styles.button}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger ?? <Icon name="more" size={20} />}
      </button>
      {open && (
        <ul ref={list} id={menuId} role="menu" className={styles.menu} data-align={alignStart ? 'start' : undefined}>
          {items.map((item) => (
            <li key={item.id} role="none">
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={styles.item}
                onClick={() => {
                  setOpen(false)
                  item.onSelect()
                }}
              >
                <Icon name={item.icon} size={18} />
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
