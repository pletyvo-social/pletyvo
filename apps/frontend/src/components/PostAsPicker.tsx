import { useId } from 'react'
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

/** "Post as:" the user, one of their personas, or the group: one choice, as radio buttons. */
export function PostAsPicker({ identities, value, onChange, newPersonaHref }: Props) {
  const { t } = useTranslation()
  const labelId = useId()
  return (
    <div className={styles.picker}>
      <span id={labelId} className={styles.label}>
        {t('composer.postAs')}
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className={styles.choices}>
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
              className={styles.choice}
              onClick={() => onChange(identity.key)}
            >
              <Avatar initial={initialOf(name)} color={look.color} src={look.src} shape={look.shape} dashed={look.dashed} size={28} />
              <span className={styles.name}>{name}</span>
              {identity.kind === 'persona' && <span className={styles.tag}>{t('post.chipPersona')}</span>}
              {identity.kind === 'group' && <span className={styles.tag}>{t('composer.tagGroup')}</span>}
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
