import { ApiError, errorText } from '@pletyvo/api-client/api'
import { ACCENT_TOKEN, initialOf } from '@pletyvo/core/myProfile'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, avatarOf } from '@pletyvo/core/views'
import type { Persona } from '@pletyvo/types'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { Avatar } from '../components/Avatar'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import authorStyles from '../components/AuthorMarks.module.css'
import styles from './PersonaPage.module.css'

/** `/persona/:name`: a persona's card, as the viewer may see it. */
export function PersonaPage() {
  const { t, i18n } = useTranslation()
  const { name = '' } = useParams()
  const persona = useResource<Persona>(`/personas/${encodeURIComponent(name)}`)
  const { loaded } = persona
  if (loaded.status === 'failed' && loaded.error instanceof ApiError && loaded.error.status === 404) {
    return (
      <Card>
        <p>{t('persona.notFound')}</p>
      </Card>
    )
  }
  if (loaded.status !== 'ready') {
    return (
      <LoadState
        failed={loaded.status === 'failed'}
        message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
        onRetry={persona.retry}
      />
    )
  }
  const p = loaded.data
  const shown = p.actor.displayName ? actorName(p.actor) : t('persona.deleted')
  const look = avatarOf(p.actor)
  const since = new Date(p.createdAt).toLocaleDateString(i18n.resolvedLanguage, { month: 'long', year: 'numeric' })

  return (
    <Card padded={false} className={styles.card}>
      <div className={styles.band} style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[p.accent]})` }} />
      <div className={styles.body}>
        <Avatar
          initial={initialOf(shown)}
          color={look.color}
          src={p.actor.avatar?.url}
          size={88}
          ring
          dashed
          className={styles.avatar}
        />
        <h1 className={styles.name}>
          {shown}
          <span className={authorStyles.chip}>{t('post.chipPersona')}</span>
        </h1>
        <p className={styles.meta}>
          {t('persona.inGroup')} <Link to={`/g/${p.group.slug}`}>{p.group.name}</Link> · {t('persona.since', { date: since })}
        </p>
        {p.deleted && <p className={styles.meta}>{t('persona.deletedCard')}</p>}
        {(p.bio || !p.deleted) && <p className={styles.bio}>{p.bio ?? t('persona.noBio')}</p>}
        <div className={styles.owner}>
          {p.writtenBy ? (
            <>
              {p.writtenBy.visibleTo === 'moderators' && <Icon name="lock" size={12} />}
              {t('persona.writtenBy')}{' '}
              <ActorLink actor={p.writtenBy.actor} className={authorStyles.who}>
                {actorName(p.writtenBy.actor)}
              </ActorLink>
              {p.writtenBy.visibleTo === 'moderators' && <> · {t('post.modsOnly')}</>}
            </>
          ) : (
            t('persona.mainHidden')
          )}
        </div>
        {p.permissions.edit && (
          <Link to={`/g/${p.group.slug}/personas?edit=${p.actor.username}`} className={styles.edit}>
            {t('persona.edit')}
          </Link>
        )}
      </div>
    </Card>
  )
}
