import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Avatar } from '../components/Avatar'
import { BlockDialog } from '../components/BlockDialog'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FilterTabs } from '../components/FilterTabs'
import { LoadState } from '../components/LoadState'
import { Menu, type MenuEntry } from '../components/Menu'
import { TextField } from '../components/TextField'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { errorText } from '../lib/api'
import {
  banUser,
  blockUser,
  type ModeratedUser,
  type ModerationFilter,
  unbanUser,
  unblockUser,
  unverifyUser,
  verifyUser,
} from '../lib/moderation'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { usePaged } from '../lib/usePaged'
import { actorName, actorPath, avatarOf, serverOf } from '../lib/views'
import page from './Page.module.css'
import styles from './ModerationPage.module.css'

const PAGE_SIZE = 20
/** How long the typing pauses before the list is searched. */
const SEARCH_DELAY_MS = 300
const FILTERS: ModerationFilter[] = ['all', 'blocked', 'banned', 'verified', 'admins']

/** Administrators see the real name: "Banned User" is what everyone else sees. */
const realName = (user: ModeratedUser) => actorName({ ...user.actor, banned: false })

/**
 * The people of this server, for its administrators: find someone, verify
 * them, block them for a while, ban them, and undo each. Other
 * administrators are listed without actions. `RequireAdmin` lets only
 * administrators in; the server checks too.
 */
export function ModerationPage() {
  const { t, i18n } = useTranslation()
  const { profile } = useMyProfile()
  const [filter, setFilter] = useState<ModerationFilter>('all')
  const [typed, setTyped] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [blocking, setBlocking] = useState<ModeratedUser | null>(null)
  const [banning, setBanning] = useState<ModeratedUser | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [typed])

  const search = new URLSearchParams({ filter })
  if (query) search.set('q', query)
  const list = usePaged<ModeratedUser>(`/admin/users?${search.toString()}`, PAGE_SIZE, (user) => user.actor.id)

  /** Puts the person as the server now has them in their row. */
  const show = (next: ModeratedUser) =>
    list.update(
      (user) => user.actor.id === next.actor.id,
      () => next,
    )

  async function run(action: () => Promise<ModeratedUser>) {
    setError('')
    try {
      show(await action())
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  const when = (iso: string) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

  function actions(user: ModeratedUser): MenuEntry[] {
    const username = user.actor.username ?? ''
    const verify: MenuEntry = user.verified
      ? { id: 'unverify', label: t('moderation.actions.unverify'), icon: 'close', onSelect: () => void run(() => unverifyUser(username)) }
      : { id: 'verify', label: t('moderation.actions.verify'), icon: 'check', onSelect: () => void run(() => verifyUser(username)) }
    // A banned person can't be blocked for a while as well: the ban is lifted first.
    const block: MenuEntry[] = user.banned
      ? []
      : user.blockedUntil
        ? [
            { id: 'changeBlock', label: t('moderation.actions.changeBlock'), icon: 'pencil', onSelect: () => setBlocking(user) },
            { id: 'unblock', label: t('moderation.actions.unblock'), icon: 'clock', onSelect: () => void run(() => unblockUser(username)) },
          ]
        : [{ id: 'block', label: t('moderation.actions.block'), icon: 'clock', onSelect: () => setBlocking(user) }]
    const ban: MenuEntry = user.banned
      ? { id: 'unban', label: t('moderation.actions.unban'), icon: 'key', onSelect: () => void run(() => unbanUser(username)) }
      : { id: 'ban', label: t('moderation.actions.ban'), icon: 'lock', onSelect: () => setBanning(user) }
    return [verify, ...block, { id: 'banAbove', separator: true }, ban]
  }

  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('moderation.title')}</h1>
      <Card className={styles.controls}>
        <TextField
          type="search"
          label={t('moderation.search')}
          value={typed}
          maxLength={100}
          onChange={(event) => setTyped(event.target.value)}
        />
        <FilterTabs
          label={t('moderation.filtersLabel')}
          value={filter}
          options={FILTERS.map((value) => ({ value, label: t(`moderation.filters.${value}`) }))}
          onChange={setFilter}
        />
      </Card>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {list.status !== 'ready' ? (
        <LoadState
          failed={list.status === 'failed'}
          message={list.status === 'failed' ? errorText(list.error) : undefined}
          onRetry={list.retry}
        />
      ) : list.items.length === 0 ? (
        <Card>
          <p className={page.mutedText}>{t('moderation.empty')}</p>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className={styles.list} aria-busy={list.stale || undefined}>
            {list.items.map((user) => {
              const name = realName(user)
              return (
                <li key={user.actor.id} className={styles.row}>
                  <Avatar initial={initialOf(name)} {...avatarOf(user.actor)} size={44} />
                  <div className={styles.info}>
                    <div className={styles.nameRow}>
                      <h2 className={styles.name}>
                        <Link to={actorPath(user.actor, profile.handle)}>{name}</Link>
                      </h2>
                      {user.verified && <VerifiedBadge server={serverOf(user.actor.handle)} />}
                    </div>
                    <div className={styles.sub}>{user.actor.handle}</div>
                    {(user.role === 'admin' || user.blockedUntil || user.banned) && (
                      <div className={styles.marks}>
                        {user.role === 'admin' && <span className={styles.mark}>{t('moderation.marks.admin')}</span>}
                        {user.blockedUntil && (
                          <span className={styles.mark} data-tone="warn">
                            {t('moderation.marks.blockedUntil', { date: when(user.blockedUntil) })}
                          </span>
                        )}
                        {user.banned && (
                          <span className={styles.mark} data-tone="danger">
                            {t('moderation.marks.banned')}
                          </span>
                        )}
                      </div>
                    )}
                    {user.blockedUntil && user.blockReason && (
                      <p className={styles.reason}>{t('moderation.reason', { reason: user.blockReason })}</p>
                    )}
                  </div>
                  {user.role !== 'admin' && <Menu label={t('moderation.actionsFor', { name })} items={actions(user)} />}
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      {list.status === 'ready' && list.more === 'failed' && (
        <p role="alert" className={styles.error}>
          {t('app.errors.unexpected')}
        </p>
      )}
      {list.status === 'ready' && !list.stale && list.more !== 'done' && (
        <Button variant="secondary" className={styles.more} disabled={list.more === 'loading'} onClick={list.loadMore}>
          {t('moderation.more')}
        </Button>
      )}

      <BlockDialog
        open={blocking !== null}
        name={blocking ? realName(blocking) : ''}
        initial={
          blocking?.blockedUntil && blocking.blockReason ? { until: blocking.blockedUntil, reason: blocking.blockReason } : undefined
        }
        onSubmit={async (input) => {
          if (!blocking) return
          show(await blockUser(blocking.actor.username ?? '', input))
          setBlocking(null)
        }}
        onCancel={() => setBlocking(null)}
      />
      <ConfirmDialog
        open={banning !== null}
        title={t('moderation.ban.title', { name: banning ? realName(banning) : '' })}
        confirmLabel={t('moderation.ban.confirm')}
        onConfirm={() => {
          const user = banning
          setBanning(null)
          if (user) void run(() => banUser(user.actor.username ?? ''))
        }}
        onCancel={() => setBanning(null)}
      >
        <p>{t('moderation.ban.body')}</p>
      </ConfirmDialog>
    </main>
  )
}
