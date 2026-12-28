import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { keyboardIsOpen, partAboveKeyboard } from '../lib/fitAboveKeyboard'
import { Icon, type IconName } from './Icon'
import styles from './Menu.module.css'

export type MenuItem = { id: string; label: string; icon: IconName; onSelect: () => void }
/** A line between groups of items: not an item, the arrow keys pass over it. */
export type MenuSeparator = { id: string; separator: true }
export type MenuEntry = MenuItem | MenuSeparator

type Props = {
  items: MenuEntry[]
  /** Names the button for screen readers. */
  label: string
  /** What the button shows; "⋯" by default. */
  trigger?: ReactNode
  buttonClassName?: string
  /** Set to open and close the menu from outside (a tap on a message, say); it then asks through `onOpenChange`. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Where in the window to open the list (a right click, a tap), instead of under the button. */
  at?: { x: number; y: number } | null
  /** The button can't be pressed (an action from the list is under way, say). */
  disabled?: boolean
  /** Shown above the items, in the list (quick reactions, say): the arrow keys go through its buttons first. */
  top?: ReactNode
}

/** The least room kept between an open list and the window's edge. */
const EDGE = 8
/** Between the button and the list (`.menu` in Menu.module.css). */
const GAP = 4

/** Where the list goes: moved over, upward, or held to a height that fits (it then scrolls). */
type Place = { shift: number; up: boolean; maxHeight: number | null; left?: number; top?: number }
const AS_IT_FALLS: Place = { shift: 0, up: false, maxHeight: null }

/** Below if it fits there, else above if it fits there, else the roomier side, held to its height. */
function fit(height: number, below: number, above: number): Pick<Place, 'up' | 'maxHeight'> {
  if (height <= below) return { up: false, maxHeight: null }
  if (height <= above) return { up: true, maxHeight: null }
  return above > below ? { up: true, maxHeight: Math.max(above, 0) } : { up: false, maxHeight: Math.max(below, 0) }
}

/** The window, less what an on-screen keyboard covers. */
function windowInView() {
  const { clientWidth, clientHeight } = document.documentElement
  return { top: 0, left: 0, right: clientWidth, bottom: clientHeight, ...partAboveKeyboard() }
}

/** What a list must stay within: the visible part of the nearest box that clips it, else the window. */
function limitsOf(element: HTMLElement) {
  const viewport = windowInView()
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

/**
 * Whether an on-screen keyboard is open for a field outside `menu`. Without the
 * focus the field loses the keyboard, and all of the page moves as it closes.
 */
function isWritingOutside(menu: HTMLElement | null): boolean {
  const active = document.activeElement
  return keyboardIsOpen() && !!active && active !== document.body && !menu?.contains(active)
}

/** What the arrow keys go through: the top's buttons, then the items. */
const STOPS = '[data-menu-top] button, [role="menuitem"]'

/** A button that opens a list of actions. Arrow keys move, Escape closes. */
export function Menu({ items, label, trigger, buttonClassName, open: openFromOutside, onOpenChange, at, disabled, top }: Props) {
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
  // The list hangs left from the button (or from the point it was opened at); it moves
  // over as far as it must to stay in view, and opens upward near the bottom.
  const [place, setPlace] = useState<Place>(AS_IT_FALLS)

  useLayoutEffect(() => {
    if (!open || !list.current) return
    const { left, right, top, width, height } = list.current.getBoundingClientRect()
    if (at) {
      // Fixed in the window: clipped by nothing but the window.
      const view = windowInView()
      const room = fit(height, view.bottom - EDGE - at.y, at.y - EDGE - view.top)
      const shown = room.maxHeight ?? height
      // With the keyboard open, Safari on iOS 27 counts a fixed place from
      // above the part in view, and a tap's from that part: told by where the list is now.
      const off = keyboardIsOpen() ? top - parseFloat(list.current.style.top) : 0
      setPlace({
        shift: 0,
        up: false,
        maxHeight: room.maxHeight,
        left: Math.max(EDGE, Math.min(at.x, view.right - EDGE - width)),
        top: (room.up ? at.y - shown : at.y) - off,
      })
    } else if (button.current) {
      const limits = limitsOf(root.current ?? list.current)
      const shift = left < limits.left + EDGE ? limits.left + EDGE - left : right > limits.right - EDGE ? limits.right - EDGE - right : 0
      const above = button.current.getBoundingClientRect().top - GAP - (limits.top + EDGE)
      setPlace({ shift, ...fit(height, limits.bottom - EDGE - top, above) })
    }
    return () => setPlace(AS_IT_FALLS)
  }, [open, at])

  // The newest `onOpenChange`, though the listener below was added before it came.
  const closeFromOutside = useEffectEvent(() => setOpen(false))

  useEffect(() => {
    if (!open) return
    // Not scrolled to: a list opened at a point is already where it is seen.
    if (!isWritingOutside(root.current)) root.current?.querySelector<HTMLElement>(STOPS)?.focus({ preventScroll: true })
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) closeFromOutside()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  useEffect(() => {
    if (!open || !at) return
    // A list fixed at a point would stay put while what it was opened on scrolls away.
    function scrolled(e: Event) {
      if (!list.current?.contains(e.target as Node)) closeFromOutside()
    }
    document.addEventListener('scroll', scrolled, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', scrolled, { capture: true })
  }, [open, at])

  /** Closes the list and gives the focus back to the button (without scrolling to it, if it is out of view), unless a field kept it. */
  function close() {
    setOpen(false)
    if (!isWritingOutside(root.current)) button.current?.focus({ preventScroll: true })
  }

  function keys(e: KeyboardEvent) {
    const all = [...(root.current?.querySelectorAll<HTMLElement>(STOPS) ?? [])]
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (at >= 0 || !(e.target as Element).closest('[data-menu-top]'))) {
      // A field or a grid in the top keeps its own arrows.
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      all[(at + step + all.length) % all.length]?.focus()
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div
      ref={root}
      className={styles.root}
      onKeyDown={open ? keys : undefined}
      onMouseDown={(e) => {
        // The press would take the focus from the field being written in (`isWritingOutside`).
        if (isWritingOutside(root.current) && !(e.target as Element).closest('input, textarea')) e.preventDefault()
      }}
    >
      <button
        ref={button}
        type="button"
        className={buttonClassName ?? styles.button}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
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
          data-up={place.up || undefined}
          style={{
            ...(place.shift ? { translate: `${place.shift}px 0` } : {}),
            ...(at ? { position: 'fixed', left: place.left ?? at.x, top: place.top ?? at.y, right: 'auto' } : {}),
            ...(place.maxHeight !== null ? { maxHeight: place.maxHeight, overflowY: 'auto' } : {}),
          }}
        >
          {top && (
            <li role="none" data-menu-top="" className={styles.top}>
              {top}
            </li>
          )}
          {items.map((item) =>
            'separator' in item ? (
              <li key={item.id} role="separator" className={styles.separator} />
            ) : (
              <li key={item.id} role="none">
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={styles.item}
                  onClick={() => {
                    // The keyboard's place goes back to the button, before the item takes it anywhere else.
                    close()
                    item.onSelect()
                  }}
                >
                  <Icon name={item.icon} size={18} />
                  {item.label}
                </button>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  )
}
