import { errorText } from '@pletyvo/api-client/api'
import { banUser, blockUser, unbanUser, unblockUser, unverifyUser, verifyUser } from '@pletyvo/core/moderation'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { usePaged } from '@pletyvo/core/usePaged'
import { actorName, actorPath, serverOf } from '@pletyvo/core/views'
import type { ModeratedUser, ModerationFilter } from '@pletyvo/types'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ActorAvatar } from '../components/ActorAvatar'
import { BlockDialog } from '../components/BlockDialog'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FilterTabs } from '../components/FilterTabs'
import { LoadState } from '../components/LoadState'
import { Menu, type MenuEntry } from '../components/Menu'
import { TextField } from '../components/TextField'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { ModerationFederations } from './ModerationFederations'
import { ModerationRules } from './ModerationRules'
import page from './Page.module.css'
import styles from './ModerationPage.module.css'

const PAGE_SIZE = 20
/** How long the typing pauses before the list is searched. */
const SEARCH_DELAY_MS = 300
const FILTERS: ModerationFilter[] = ['all', 'blocked', 'banned', 'verified', 'admins']

/** Administrators see the real name: "Banned User" is what everyone else sees. */
const realName = (user: ModeratedUser) => actorName({ ...user.actor, banned: false })

/** Whether the person belongs under the filter, as the server would list them. */
function matches(user: ModeratedUser, filter: ModerationFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'blocked':
      return user.blockedUntil !== null
    case 'banned':
      return user.banned
    case 'verified':
      return user.verified
    case 'admins':
      return user.role === 'admin'
  }
}

export type ModerationTab = 'people' | 'federations' | 'rules'

/**
 * The Moderation page, for this server's administrators: its people
 * (`/moderation`), the servers it blocks (`/moderation/federations`) and its
 * rules (`/moderation/rules`), a tab each. `RequireAdmin` lets only
 * administrators in; the server checks too.
 */
export function ModerationPage({ tab = 'people' }: { tab?: ModerationTab }) {
  const { t } = useTranslation()
  const tabs: { value: ModerationTab; to: string }[] = [
    { value: 'people', to: '/moderation' },
    { value: 'federations', to: '/moderation/federations' },
    { value: 'rules', to: '/moderation/rules' },
  ]
  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('moderation.title')}</h1>
      <nav aria-label={t('moderation.tabsLabel')} className={styles.tabs}>
        {tabs.map(({ value, to }) => (
          <Link key={value} to={to} className={styles.tab} aria-current={tab === value ? 'page' : undefined}>
            {t(`moderation.tabs.${value}`)}
          </Link>
        ))}
      </nav>
      {tab === 'people' && <ModerationPeople />}
      {tab === 'federations' && <ModerationFederations />}
      {tab === 'rules' && <ModerationRules />}
    </main>
  )
}

/**
 * The People tab: the people of this server: find someone, verify them,
 * block them for a while, ban them, and undo each. Other administrators
 * are listed without actions.
 */
function ModerationPeople() {
  const { t, i18n } = useTranslation()
  const { profile } = useMyProfile()
  const [filter, setFilter] = useState<ModerationFilter>('all')
  const [typed, setTyped] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [blocking, setBlocking] = useState<ModeratedUser | null>(null)
  const [banning, setBanning] = useState<ModeratedUser | null>(null)
  /** The people an action is under way for: one at a time each, so an older answer can't undo a newer one. */
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [typed])

  const search = new URLSearchParams({ filter })
  if (query) search.set('q', query)
  const list = usePaged<ModeratedUser>(`/admin/users?${search.toString()}`, PAGE_SIZE, (user) => user.actor.id)

  /** Puts the person as the server now has them in their row, or drops the row when the filter no longer takes them. */
  function show(next: ModeratedUser) {
    const same = (user: ModeratedUser) => user.actor.id === next.actor.id
    if (matches(next, filter)) list.update(same, () => next)
    else list.remove(same)
  }

  /** Runs an action for the person; a failure shows above the list, or, with `rethrow`, goes to the dialog that asked. */
  async function run(user: ModeratedUser, action: () => Promise<ModeratedUser>, { rethrow = false } = {}) {
    const id = user.actor.id
    setError('')
    setPending((ids) => new Set(ids).add(id))
    try {
      show(await action())
    } catch (failure) {
      if (rethrow) throw failure
      setError(errorText(failure))
    } finally {
      setPending((ids) => {
        const rest = new Set(ids)
        rest.delete(id)
        return rest
      })
    }
  }

  const when = (iso: string) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

  function actions(user: ModeratedUser): MenuEntry[] {
    const username = user.actor.username ?? ''
    const verify: MenuEntry = user.verified
      ? { id: 'unverify', label: t('moderation.actions.unverify'), icon: 'close', onSelect: () => void run(user, () => unverifyUser(username)) }
      : { id: 'verify', label: t('moderation.actions.verify'), icon: 'check', onSelect: () => void run(user, () => verifyUser(username)) }
    // A banned person can't be blocked for a while as well: the ban is lifted first.
    const block: MenuEntry[] = user.banned
      ? []
      : user.blockedUntil
        ? [
            { id: 'changeBlock', label: t('moderation.actions.changeBlock'), icon: 'pencil', onSelect: () => setBlocking(user) },
            { id: 'unblock', label: t('moderation.actions.unblock'), icon: 'clock', onSelect: () => void run(user, () => unblockUser(username)) },
          ]
        : [{ id: 'block', label: t('moderation.actions.block'), icon: 'clock', onSelect: () => setBlocking(user) }]
    const ban: MenuEntry = user.banned
      ? { id: 'unban', label: t('moderation.actions.unban'), icon: 'key', onSelect: () => void run(user, () => unbanUser(username)) }
      : { id: 'ban', label: t('moderation.actions.ban'), icon: 'lock', onSelect: () => setBanning(user) }
    return [verify, ...block, { id: 'banAbove', separator: true }, ban]
  }

  return (
    <>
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
              const busy = pending.has(user.actor.id)
              return (
                <li key={user.actor.id} className={styles.row} aria-busy={busy || undefined}>
                  <ActorAvatar actor={user.actor} size={44} />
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
                  {user.role !== 'admin' && (
                    <Menu label={t('moderation.actionsFor', { name })} items={actions(user)} disabled={busy} />
                  )}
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
          const user = blocking
          // Failed: the dialog stays open, with the answer in it.
          await run(user, () => blockUser(user.actor.username ?? '', input), { rethrow: true })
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
          if (user) void run(user, () => banUser(user.actor.username ?? ''))
        }}
        onCancel={() => setBanning(null)}
      >
        <p>{t('moderation.ban.body')}</p>
      </ConfirmDialog>
    </>
  )
}
