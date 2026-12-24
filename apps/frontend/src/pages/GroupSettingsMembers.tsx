import { type FormEvent, type ReactNode, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActorLink } from '../components/ActorLink'
import { ActorAvatar } from '../components/ActorAvatar'
import { Button } from '../components/Button'
import { buttonClassName } from '../components/buttonClassName'
import { Card, CardTitle } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { LoadState } from '../components/LoadState'
import { Menu } from '../components/Menu'
import { TextField } from '../components/TextField'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { api, ApiError, errorText } from '../lib/api'
import { approveMember, banMember, giveRole, inviteMember, outranks, removeMember, rolesToGive } from '../lib/groups'
import { useResource } from '../lib/useResource'
import { actorName, serverOf, type GroupRole, type GroupView, type MemberView, type Page } from '../lib/views'
import members from './GroupMembersPage.module.css'
import styles from './GroupSettingsPage.module.css'

const PAGE_SIZE = 50

/** What the moderator is about to do, and to whom. */
type Action = { kind: 'kick' | 'ban' | 'unban' | 'makeOwner'; member: MemberView }

/**
 * Answers that mean someone else changed the membership first (another
 * moderator, or the person themselves): the lists are read afresh.
 */
const CHANGED_MEANWHILE = new Set(['MEMBERSHIP_CHANGED', 'MEMBER_STATUS_CONFLICT', 'MEMBER_NOT_FOUND'])

/**
 * How the backend finds someone in the group's lists: by their full handle,
 * since a person of another server may share a username with one here.
 */
const addressOf = (m: MemberView) => m.actor.handle ?? m.actor.username ?? m.actor.id

/**
 * One membership: a person can leave, be removed or be refused and come
 * back, and that's another one, which must not be hidden with the first.
 */
const keyOf = (m: MemberView) => m.id ?? `${m.actor.id}|${m.status}|${m.joinedAt ?? ''}`

/**
 * One of the group's lists (its requests, invitations, members or bans),
 * page by page, as this tab changes it: who leaves a list is taken off it,
 * who joins one (approved, invited, banned) is put on top.
 */
function useMemberList(slug: string, status: MemberView['status']) {
  const path = `/groups/${encodeURIComponent(slug)}/members?status=${status}&limit=${PAGE_SIZE}`
  const first = useResource<Page<MemberView>>(path)
  const [more, setMore] = useState<{ items: MemberView[]; cursor: string | null } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState('')
  // Memberships ended here (`keyOf`), and bans made here.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [added, setAdded] = useState<MemberView[]>([])
  // Members given another role here, in their place in the list.
  const [changed, setChanged] = useState<ReadonlyMap<string, MemberView>>(new Map())

  const { loaded } = first
  const seen = new Set<string>()
  const items = [...added, ...(loaded.status === 'ready' ? loaded.data.items : []), ...(more?.items ?? [])].filter(
    (m) => !gone.has(keyOf(m)) && !seen.has(m.actor.id) && !!seen.add(m.actor.id),
  ).map((m) => changed.get(keyOf(m)) ?? m)
  const cursor = more ? more.cursor : loaded.status === 'ready' ? loaded.data.nextCursor : null

  async function loadMore() {
    if (!cursor || loadingMore) return
    setLoadingMore(true)
    setMoreError('')
    try {
      const next = await api<Page<MemberView>>(`${path}&cursor=${encodeURIComponent(cursor)}`)
      setMore((m) => ({ items: [...(m?.items ?? []), ...next.items], cursor: next.nextCursor }))
    } catch (failure) {
      setMoreError(errorText(failure))
    } finally {
      setLoadingMore(false)
    }
  }

  return {
    loaded,
    /** Reads the list afresh, forgetting what this tab changed. */
    retry: () => {
      setMore(null)
      setGone(new Set())
      setAdded([])
      setChanged(new Map())
      first.retry()
    },
    items,
    cursor,
    loadMore,
    loadingMore,
    moreError,
    /** Shows `now` in the place of `was`. */
    replace: (was: MemberView, now: MemberView) => setChanged((c) => new Map(c).set(keyOf(was), now)),
    drop: (member: MemberView) => setGone((g) => new Set(g).add(keyOf(member))),
    add: (member: MemberView) => {
      setGone((g) => {
        const next = new Set(g)
        next.delete(keyOf(member))
        return next
      })
      setAdded((a) => [member, ...a.filter((m) => m.actor.id !== member.actor.id)])
    },
  }
}

/**
 * The settings' Members tab, for moderators and up: requests to join, to
 * approve or refuse; invitations, to send (to people here or on another
 * Pletyvo server) and take back; the group's members, to kick (they may
 * join again) or ban; and its bans, to lift. Only those of lower rank than
 * the viewer get Remove and Ban, and Role from admins and owners: making
 * someone an owner, which nobody can take back, asks first. Approving, refusing and taking back act
 * at once: each can be undone by asking or inviting again.
 */
export function GroupSettingsMembers({ group }: { group: GroupView }) {
  const { t } = useTranslation()
  const pending = useMemberList(group.slug, 'pending')
  const invited = useMemberList(group.slug, 'invited')
  const active = useMemberList(group.slug, 'active')
  const banned = useMemberList(group.slug, 'banned')
  const [action, setAction] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Rows with a call on the way: their buttons wait for its answer.
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set())
  const workingNow = useRef(new Set<string>())
  const myRole = group.membership?.status === 'active' ? group.membership.role : null

  /** Shows what went wrong; when someone else changed things first, the lists as they are now. */
  function failed(failure: unknown) {
    setError(errorText(failure))
    if (failure instanceof ApiError && CHANGED_MEANWHILE.has(failure.code)) {
      for (const list of [pending, invited, active, banned]) list.retry()
    }
  }

  /** Runs `act` for one row, once at a time. */
  async function onRow(member: MemberView, act: () => Promise<void>) {
    const id = member.actor.id
    if (workingNow.current.has(id)) return
    workingNow.current.add(id)
    setWorking(new Set(workingNow.current))
    setError('')
    try {
      await act()
    } catch (failure) {
      failed(failure)
    } finally {
      workingNow.current.delete(id)
      setWorking(new Set(workingNow.current))
    }
  }

  const approve = (m: MemberView) =>
    onRow(m, async () => {
      const now = await approveMember(group.slug, addressOf(m))
      pending.drop(m)
      active.add(now)
    })

  /** Refuses a request or takes back an invitation. */
  const withdraw = (m: MemberView, list: typeof pending) =>
    onRow(m, async () => {
      await removeMember(group.slug, addressOf(m), m.status)
      list.drop(m)
    })

  const changeRole = (m: MemberView, role: GroupRole) =>
    onRow(m, async () => {
      active.replace(m, await giveRole(group.slug, addressOf(m), role))
    })

  async function confirm() {
    if (!action || busy) return
    const { kind, member } = action
    const address = addressOf(member)
    setBusy(true)
    setError('')
    try {
      if (kind === 'ban') {
        const now = await banMember(group.slug, address)
        active.drop(member)
        banned.add(now)
      } else if (kind === 'makeOwner') {
        active.replace(member, await giveRole(group.slug, address, 'owner'))
      } else {
        await removeMember(group.slug, address, member.status)
        ;(kind === 'kick' ? active : banned).drop(member)
      }
      setAction(null)
    } catch (failure) {
      setAction(null)
      failed(failure)
    } finally {
      setBusy(false)
    }
  }

  const rowButton = (m: MemberView, label: string, onClick: () => void) => (
    <Button variant="secondary" size="sm" disabled={working.has(m.actor.id)} onClick={onClick}>
      {label}
    </Button>
  )
  // An open group has no requests, unless some came while it was closed:
  // shown while some are left (on this page or the next), and when they
  // couldn't be read, to try again.
  const showRequests =
    group.joinPolicy !== 'open' ||
    pending.loaded.status === 'failed' ||
    pending.items.length > 0 ||
    pending.cursor !== null

  const name = action ? actorName(action.member.actor) : ''
  // An owner on another server than the group's: whoever runs that server could act as them.
  const ownerServer = action?.kind === 'makeOwner' ? serverOf(action.member.actor.handle) : undefined
  const ownerElsewhere = ownerServer !== undefined && ownerServer !== serverOf(group.handle)

  return (
    <>
      {error && (
        <p role="alert" className={members.error}>
          {error}
        </p>
      )}
      {showRequests && (
        <MemberList
          title={t('groupSettings.membersTab.requests')}
          list={pending}
          empty={t('groupSettings.membersTab.noRequests')}
          actions={(m) => (
            <>
              {rowButton(m, t('groupSettings.membersTab.approve'), () => void approve(m))}
              {rowButton(m, t('groupSettings.membersTab.refuse'), () => void withdraw(m, pending))}
            </>
          )}
        />
      )}
      <MemberList
        title={t('groupSettings.membersTab.invitations')}
        list={invited}
        empty={t('groupSettings.membersTab.noInvitations')}
        header={<InviteForm slug={group.slug} onInvited={invited.add} />}
        actions={(m) => rowButton(m, t('groupSettings.membersTab.takeBack'), () => void withdraw(m, invited))}
      />
      <MemberList
        title={t('groupSettings.membersTab.members')}
        list={active}
        empty={t('groupSettings.membersTab.noMembers')}
        actions={(m) =>
          outranks(myRole, m.role) && (
            <>
              {rolesToGive(myRole, m.role).length > 0 && (
                <Menu
                  label={t('groupSettings.membersTab.roleOf', { name: actorName(m.actor) })}
                  trigger={t('groupSettings.membersTab.role')}
                  buttonClassName={buttonClassName('secondary', 'sm')}
                  disabled={working.has(m.actor.id)}
                  items={rolesToGive(myRole, m.role).map((role) => ({
                    id: role,
                    label: t(`groupSettings.membersTab.make.${role}`),
                    icon: 'friends' as const,
                    onSelect: () => (role === 'owner' ? setAction({ kind: 'makeOwner', member: m }) : void changeRole(m, role)),
                  }))}
                />
              )}
              <Button variant="secondary" size="sm" onClick={() => setAction({ kind: 'kick', member: m })}>
                {t('groupSettings.membersTab.kick')}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setAction({ kind: 'ban', member: m })}>
                {t('groupSettings.membersTab.ban')}
              </Button>
            </>
          )
        }
      />
      <MemberList
        title={t('groupSettings.membersTab.banned')}
        list={banned}
        empty={t('groupSettings.membersTab.noBans')}
        actions={(m) =>
          outranks(myRole, m.role) && (
            <Button variant="secondary" size="sm" onClick={() => setAction({ kind: 'unban', member: m })}>
              {t('groupSettings.membersTab.unban')}
            </Button>
          )
        }
      />
      <ConfirmDialog
        open={!!action}
        title={action ? t(`groupSettings.membersTab.${action.kind}Title`, { name }) : ''}
        confirmLabel={action ? t(`groupSettings.membersTab.${action.kind}`) : ''}
        onConfirm={() => void confirm()}
        onCancel={() => !busy && setAction(null)}
      >
        {action && <p>{t(`groupSettings.membersTab.${action.kind}Body`, { name })}</p>}
        {ownerElsewhere && <p>{t('groupSettings.membersTab.makeOwnerElsewhere', { name, server: ownerServer })}</p>}
      </ConfirmDialog>
    </>
  )
}

/**
 * Invites someone by their address: a username here, or `@name@server` on
 * another Pletyvo server. What went wrong shows under the field, which
 * keeps what was typed.
 */
function InviteForm({ slug, onInvited }: { slug: string; onInvited: (member: MemberView) => void }) {
  const { t } = useTranslation()
  const [handle, setHandle] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const sendingNow = useRef(false)
  const typed = handle.trim()

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!typed || sendingNow.current) return
    sendingNow.current = true
    setSending(true)
    setError('')
    const sent = typed
    try {
      onInvited(await inviteMember(slug, sent))
      // Unless another address was typed meanwhile.
      setHandle((now) => (now.trim() === sent ? '' : now))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      sendingNow.current = false
      setSending(false)
    }
  }

  return (
    <form className={styles.invite} onSubmit={(e) => void submit(e)} noValidate>
      <TextField
        className={styles.inviteField}
        name="invite"
        label={t('groupSettings.membersTab.inviteLabel')}
        hint={t('groupSettings.membersTab.inviteHint')}
        error={error || undefined}
        value={handle}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(e) => {
          setHandle(e.target.value)
          setError('')
        }}
      />
      <Button type="submit" disabled={!typed || sending}>
        {t('groupSettings.membersTab.invite')}
      </Button>
    </form>
  )
}

function MemberList({
  title,
  list,
  empty,
  header,
  actions,
}: {
  title: string
  list: ReturnType<typeof useMemberList>
  empty: string
  /** Under the title, above the list: the invitations' form. */
  header?: ReactNode
  actions: (member: MemberView) => ReactNode
}) {
  const { t } = useTranslation()
  const { loaded } = list
  return (
    <section className={styles.section}>
      <Card padded={false}>
        <div className={styles.listTitle}>
          <CardTitle>{title}</CardTitle>
        </div>
        {header}
        {loaded.status !== 'ready' ? (
          <LoadState
            failed={loaded.status === 'failed'}
            message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
            onRetry={list.retry}
          />
        ) : list.items.length === 0 ? (
          <p className={styles.empty}>{empty}</p>
        ) : (
          <ul className={members.list}>
            {list.items.map((m) => (
              <li key={m.actor.id} className={`${members.row} ${styles.row}`}>
                <ActorLink actor={m.actor} className={members.avatarLink} title={actorName(m.actor)}>
                  <ActorAvatar actor={m.actor} size={44} />
                </ActorLink>
                <div className={members.info}>
                  <div className={members.nameRow}>
                    <ActorLink actor={m.actor} className={members.name}>
                      {actorName(m.actor)}
                    </ActorLink>
                    {m.actor.verified && <VerifiedBadge server={serverOf(m.actor.handle)} />}
                    {m.role !== 'member' && <span className={members.role}>{t(`groupList.role.${m.role}`)}</span>}
                  </div>
                  <div className={members.sub}>{m.actor.handle}</div>
                </div>
                <div className={styles.actions}>{actions(m)}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {list.moreError && (
        <p role="alert" className={members.error}>
          {list.moreError}
        </p>
      )}
      {loaded.status === 'ready' && list.cursor && (
        <Button variant="secondary" className={members.more} disabled={list.loadingMore} onClick={() => void list.loadMore()}>
          {t('groupList.more')}
        </Button>
      )}
    </section>
  )
}
