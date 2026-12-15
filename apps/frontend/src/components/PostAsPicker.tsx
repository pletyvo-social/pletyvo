import { type KeyboardEvent, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { initialOf } from '../lib/myProfile'
import type { Identity } from '../lib/personas'
import { actorName, avatarOf } from '../lib/views'
import { Avatar } from './Avatar'
import styles from './PostAsPicker.module.css'

type Props = {
  identities: Identity[]
  value: Identity
  onChange: (key: string) => void
  /** Where to make a new persona; left out when the group allows none. */
  newPersonaHref?: string
}

const NEXT: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/**
 * "Post as:" the user, one of their personas, or the group: one choice, as
 * a radio group. One tab stop, the chosen one; the arrow keys move the
 * choice and the focus, around the ends; Home and End go to the first and last.
 */
export function PostAsPicker({ identities, value, onChange, newPersonaHref }: Props) {
  const { t } = useTranslation()
  const labelId = useId()
  const group = useRef<HTMLDivElement>(null)

  function keys(e: KeyboardEvent) {
    const at = identities.findIndex((identity) => identity.key === value.key)
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? identities.length - 1
          : e.key in NEXT
            ? (at + NEXT[e.key] + identities.length) % identities.length
            : null
    if (to === null) return
    e.preventDefault()
    onChange(identities[to].key)
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus()
  }

  return (
    <div className={styles.picker}>
      <span id={labelId} className={styles.label}>
        {t('composer.postAs')}
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className={styles.choices} ref={group} onKeyDown={keys}>
        {identities.map((identity) => {
          const look = avatarOf(identity.actor)
          const name = actorName(identity.actor)
          const checked = identity.key === value.key
          return (
            <button
              key={identity.key}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              className={styles.choice}
              onClick={() => onChange(identity.key)}
            >
              <Avatar initial={initialOf(name)} color={look.color} src={look.src} shape={look.shape} dashed={look.dashed} size={28} />
              <span className={styles.name}>{name}</span>
              {identity.kind === 'persona' && <span className={styles.tag}>{t('post.chipPersona')}</span>}
              {identity.kind === 'group' && identity.moderatorsOnly && <span className={styles.tag}>{t('composer.tagGroup')}</span>}
            </button>
          )
        })}
      </div>
      {newPersonaHref && (
        <Link to={newPersonaHref} className={styles.new}>
          + {t('composer.newPersona')}
        </Link>
      )}
    </div>
  )
}
