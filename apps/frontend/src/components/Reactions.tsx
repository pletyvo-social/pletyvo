import { QUICK_REACTIONS } from '@pletyvo/core/emoji'
import type { ReactionCount } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EmojiGrid } from './EmojiGrid'
import { Icon } from './Icon'
import styles from './Reactions.module.css'

const LONG_PRESS_MS = 500

/** Who reacted with what, for the chips' titles and their long press. */
export type Reactors = { name: string; emoji: string }[]

/**
 * The reactions under a comment or a message: each emoji with how many
 * gave it, the viewer's pressed. Tapping one gives that emoji, or takes
 * one's own back; without `onToggle` they only show. With `who`, hovering
 * a chip names who gave it, and a long press (or right click) opens `onWho`.
 */
export function ReactionChips({
  items,
  onToggle,
  who,
  onWho,
  className,
}: {
  items: ReactionCount[]
  onToggle?: (emoji: string) => void
  who?: () => Promise<Reactors>
  onWho?: () => void
  className?: string
}) {
  const { t } = useTranslation()
  // Who reacted, as asked while the reactions were `of`: once they change, it no longer says who gave which.
  const [asked, setAsked] = useState<{ of: string; names: Reactors }>()
  const asking = useRef(false)
  const now = items.map((item) => `${item.emoji}:${item.count}:${item.mine}`).join(' ')
  const names = asked?.of === now ? asked.names : undefined
  const ask = () => {
    if (!who || names || asking.current) return
    asking.current = true
    const of = now
    who().then(
      (found) => setAsked({ of, names: found }),
      // Not kept: the next hover asks again.
      () => {},
    ).finally(() => (asking.current = false))
  }
  // A press held this long opens who reacted, and the tap that ends it does nothing.
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; fired: boolean }>({ fired: false })
  const release = () => clearTimeout(press.current.timer)
  if (!items.length) return null
  const titleOf = (emoji: string) => {
    if (!names) return undefined
    const of = names.filter((each) => each.emoji === emoji).map((each) => each.name)
    // Only the newest are named: none of them may have given this one.
    if (!of.length) return undefined
    const count = items.find((item) => item.emoji === emoji)?.count ?? of.length
    const shown = of.slice(0, 10).join(', ')
    return count > of.slice(0, 10).length ? t('reactions.andMore', { names: shown, count: count - of.slice(0, 10).length }) : shown
  }
  return (
    <ul className={[styles.chips, className].filter(Boolean).join(' ')} aria-label={t('reactions.title')}>
      {items.map((item) => (
        <li key={item.emoji}>
          <button
            type="button"
            className={styles.chip}
            aria-pressed={item.mine}
            aria-disabled={onToggle ? undefined : true}
            aria-label={t('reactions.chip', { emoji: item.emoji, count: item.count })}
            title={titleOf(item.emoji)}
            onPointerEnter={ask}
            onPointerDown={() => {
              release()
              press.current.fired = false
              if (onWho)
                press.current.timer = setTimeout(() => {
                  press.current.fired = true
                  onWho()
                }, LONG_PRESS_MS)
            }}
            onPointerUp={release}
            onPointerLeave={release}
            onPointerCancel={release}
            onContextMenu={(e) => {
              if (!onWho) return
              e.preventDefault()
              if (!press.current.fired) onWho()
              press.current.fired = true
            }}
            onClick={(e) => {
              e.stopPropagation()
              if (press.current.fired) {
                press.current.fired = false
                return
              }
              onToggle?.(item.emoji)
            }}
          >
            <span className={styles.emoji}>{item.emoji}</span>
            <span className={styles.count}>{item.count}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/**
 * The quick reactions in a row, the viewer's pressed, and a chevron that
 * swaps the row for every emoji, or calls `onExpand` to show them
 * elsewhere. Picking one calls `onPick`.
 */
/**
 * The six quick reactions and a chevron to every emoji. `inMenu`, at the
 * top of a menu: there they are its items, an emoji checked when it is the
 * person's (`menuitemradio`), and the chevron one that opens a dialog.
 */
export function QuickReactions({
  current,
  onPick,
  onExpand,
  inMenu = false,
}: {
  current: string | null
  onPick: (emoji: string) => void
  onExpand?: () => void
  inMenu?: boolean
}) {
  const { t } = useTranslation()
  const [all, setAll] = useState(false)
  if (all) return <EmojiGrid onPick={onPick} autoFocusSearch />
  const chosen = (emoji: string) =>
    inMenu ? { role: 'menuitemradio', 'aria-checked': current === emoji } : { 'aria-pressed': current === emoji }
  return (
    <div className={styles.quick} role="group" aria-label={t('reactions.title')}>
      {QUICK_REACTIONS.map((emoji) => (
        <button type="button" key={emoji} {...chosen(emoji)} onClick={() => onPick(emoji)}>
          {emoji}
        </button>
      ))}
      <button
        type="button"
        className={styles.more}
        aria-label={t('reactions.more')}
        title={t('reactions.more')}
        {...(inMenu ? { role: 'menuitem', 'aria-haspopup': 'dialog' as const } : { 'aria-expanded': false })}
        onClick={() => (onExpand ? onExpand() : setAll(true))}
      >
        <Icon name="chevronDown" size={18} />
      </button>
    </div>
  )
}
