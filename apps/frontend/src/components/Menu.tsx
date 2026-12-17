import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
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
  /** Set to open and close the menu from outside (a tap on a message, say); it then asks through `onOpenChange`. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/** The least room kept between an open list and the window's edge. */
const EDGE = 8
/** Between the button and the list (`.menu` in Menu.module.css). */
const GAP = 4

/** What a list must stay within: the visible part of the nearest box that clips it, else the window. */
function limitsOf(element: HTMLElement) {
  const viewport = { top: 0, left: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight }
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent)
    if (![overflowX, overflowY].some((value) => /auto|scroll|hidden|clip/.test(value))) continue
    const box = parent.getBoundingClientRect()
    return {
      top: Math.max(box.top, viewport.top),
      left: Math.max(box.left, viewport.left),
      right: Math.min(box.right, viewport.right),
      bottom: Math.min(box.bottom, viewport.bottom),
    }
  }
  return viewport
}

/** A button that opens a list of actions. Arrow keys move, Escape closes. */
export function Menu({ items, label, trigger, buttonClassName, open: openFromOutside, onOpenChange }: Props) {
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openFromOutside ?? ownOpen
  const setOpen = (value: boolean) => {
    if (openFromOutside === undefined) setOwnOpen(value)
    onOpenChange?.(value)
  }
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const menuId = useId()
  // The list hangs left from the button; it moves over as far as it must to stay in view.
  const [shift, setShift] = useState(0)
  // Near the bottom of what holds it, the list opens upward, if it fits there.
  const [up, setUp] = useState(false)

  useLayoutEffect(() => {
    if (!open || !list.current || !button.current) return
    const { left, right, bottom, height } = list.current.getBoundingClientRect()
    const limits = limitsOf(root.current ?? list.current)
    if (left < limits.left + EDGE) setShift(limits.left + EDGE - left)
    else if (right > limits.right - EDGE) setShift(limits.right - EDGE - right)
    const room = button.current.getBoundingClientRect().top - GAP - height
    if (bottom > limits.bottom - EDGE && room >= limits.top + EDGE) setUp(true)
    return () => {
      setShift(0)
      setUp(false)
    }
  }, [open])

  // The newest `onOpenChange`, though the listener below was added before it came.
  const closeFromOutside = useEffectEvent(() => setOpen(false))

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) closeFromOutside()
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
        onClick={() => setOpen(!open)}
      >
        {trigger ?? <Icon name="more" size={20} />}
      </button>
      {open && (
        <ul
          ref={list}
          id={menuId}
          role="menu"
          className={styles.menu}
          data-up={up || undefined}
          style={shift ? { translate: `${shift}px 0` } : undefined}
        >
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
