import { ApiError } from '@pletyvo/api-client/api'
import type { GroupDevice } from '@pletyvo/core/e2ee/groupDevice'
import { setShownConversation, useThread } from '@pletyvo/core/messages/chatThread'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { type GroupShown, type GroupThread, groupThreadOf, type GroupThreadState } from '@pletyvo/core/messages/groupThread'
import { refreshUnreadMessages } from '@pletyvo/core/messages/unread'
import { actorName, otherServerOf } from '@pletyvo/core/views'
import type { AccountRecord } from '@pletyvo/e2ee'
import type { GroupChat, GroupMessageRow } from '@pletyvo/types'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from '../../components/Button'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { LoadState } from '../../components/LoadState'
import { Menu, type MenuEntry } from '../../components/Menu'
import type { GroupProfile } from '@pletyvo/e2ee'
import { ChangedKeys } from './ChangedKeys'
import { EventLine } from './EventLine'
import { GroupAvatar } from './GroupAvatar'
import { GroupFormDialog } from './GroupFormDialog'
import { GroupInvitation } from './GroupInvitation'
import { GroupInviteDialog } from './GroupInviteDialog'
import { GroupMembersDialog } from './GroupMembersDialog'
import { eventSentence } from './groupText'
import { GROUPS_PATH } from './ListFrame'
import { MessageBubble } from './MessageBubble'
import { MessageComposer } from './MessageComposer'
import { MessageScroller, type ShownRow } from './MessageScroller'
import styles from './Messages.module.css'
import { payloadLine } from './payloadLine'
import { retentionTime } from './retentionText'

type Dialog = 'members' | 'invite' | 'edit' | 'leave' | 'delete'

/**
 * One group chat: its header, what's said in it, and the field to answer; or
 * the invitation to it. `inList` and `known`: the group and its name as
 * the list has them, until it is read.
 */
export function GroupThreadView({
  device,
  id,
  inList,
  known,
  reloadList,
}: {
  device: GroupDevice
  id: string
  inList?: GroupChat
  known: GroupProfile | null
  reloadList: () => void
}) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const thread = useMemo(() => groupThreadOf(id, device), [id, device])
  const me = device.device.actor
  const about = thread.snapshot().conversation ?? inList
  // A group of another server is asked for what that one couldn't tell this one.
  const state: GroupThreadState = useThread(thread, !!about && otherServerOf(about.owner.url, me) !== null)
  const { conversation: chat, profile, people } = state
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [actionError, setActionError] = useState<unknown>(null)
  const inIt = chat?.state === 'member'

  useEffect(() => {
    if (!inIt) return
    setShownConversation(id)
    return () => setShownConversation(null)
  }, [id, inIt])

  const toList = () => void navigate(GROUPS_PATH, { replace: true })
  const blocked = () => {
    reloadList()
    void refreshUnreadMessages()
    toList()
  }
  const act = (work: () => Promise<void>) => {
    setActionError(null)
    work().catch(setActionError)
  }
  const back = (
    <Link to={GROUPS_PATH} className={styles.back} aria-label={t('groupChats.back')}>
      <Icon name="chevronLeft" />
    </Link>
  )

  if (!chat) {
    const gone = state.error instanceof ApiError && state.error.code === 'GROUP_CHAT_UNAVAILABLE'
    const name = known?.name ?? t('groupChats.unnamed')
    // Its server may never answer again: going doesn't wait for it.
    const stuck = !gone && state.status === 'failed' && inList && otherServerOf(inList.owner.url, me) ? inList : null
    const go = (from: GroupChat) => act(() => device.leave(from).then(toList))
    return (
      <section className={styles.thread} aria-label={t('groupChats.label', { name })}>
        {!gone && (
          <header className={styles.threadHead}>
            {back}
            <GroupAvatar id={id} profile={known} size={36} />
            <span className={styles.threadName}>{name}</span>
          </header>
        )}
        {gone ? (
          <div className={styles.invitation} role="alert">
            <p>{messagingErrorText(state.error)}</p>
            <Link to={GROUPS_PATH}>{t('groupChats.back')}</Link>
          </div>
        ) : (
          <LoadState failed={state.status === 'failed'} message={messagingErrorText(state.error)} onRetry={() => void thread.open()} />
        )}
        {stuck && (
          <div className={styles.stuck}>
            {actionError !== null && (
              <p className={styles.sendError} role="alert">
                {messagingErrorText(actionError)}
              </p>
            )}
            {stuck.state === 'invited' ? (
              <button type="button" className={styles.linkButton} onClick={() => go(stuck)}>
                {t('groupChats.invitation.decline')}
              </button>
            ) : (
              <>
                <button type="button" className={styles.linkButton} aria-haspopup="dialog" onClick={() => setDialog('leave')}>
                  {t('groupChats.thread.leave')}
                </button>
                <LeaveDialog
                  open={dialog === 'leave'}
                  name={name}
                  onCancel={() => setDialog(null)}
                  onConfirm={() => {
                    setDialog(null)
                    go(stuck)
                  }}
                />
              </>
            )}
          </div>
        )}
      </section>
    )
  }

  const name = profile?.name ?? t('groupChats.unnamed')
  const failure = actionError !== null && (
    <p className={styles.sendError} role="alert">
      {messagingErrorText(actionError)}
    </p>
  )
  if (!inIt)
    return (
      <section className={styles.thread} aria-label={t('groupChats.label', { name })}>
        <header className={`${styles.threadHead} ${styles.invitationHead}`}>
          {back}
          <span className={styles.threadName}>{name}</span>
        </header>
        {failure}
        <GroupInvitation thread={thread} chat={chat} profile={profile} onGone={toList} onBlocked={blocked} onChanged={setActionError} />
      </section>
    )

  const owner = chat.owner.url === me
  const acrossServers = state.members.some(({ actor }) => otherServerOf(actor.url, chat.owner.url))
  const silent = state.status === 'ready' && state.error instanceof ApiError && state.error.code === 'REMOTE_SERVER_UNREACHABLE'
  const keeps = retentionTime(t, chat.messageRetention)

  const menu: MenuEntry[] = [
    { id: 'members', label: t('groupChats.thread.members'), icon: 'groups', onSelect: () => setDialog('members') },
    ...(owner
      ? [
          { id: 'invite', label: t('groupChats.invite.title'), icon: 'userPlus' as const, onSelect: () => setDialog('invite') },
          { id: 'edit', label: t('groupChats.thread.edit'), icon: 'pencil' as const, onSelect: () => setDialog('edit') },
        ]
      : []),
    chat.muted
      ? { id: 'unmute', label: t('groupChats.thread.unmute'), icon: 'bell', onSelect: () => act(() => thread.mute(false)) }
      : { id: 'mute', label: t('groupChats.thread.mute'), icon: 'bellOff', onSelect: () => act(() => thread.mute(true)) },
    { id: 'line', separator: true },
    owner
      ? { id: 'delete', label: t('groupChats.thread.delete'), icon: 'trash', onSelect: () => setDialog('delete') }
      : { id: 'leave', label: t('groupChats.thread.leave'), icon: 'signOut', onSelect: () => setDialog('leave') },
  ]

  const nameOf = (url: string) => {
    const actor = people.get(url)
    return actor ? actorName(actor) : '?'
  }
  const listed = (names: string[]) => new Intl.ListFormat(i18n.resolvedLanguage ?? 'en').format(names)
  const sentence = (row: GroupMessageRow, proven: boolean) =>
    row.event &&
    eventSentence(t, {
      event: row.event,
      proven,
      sender: people.get(row.senderUri) ?? null,
      subject: people.get(row.event.subjectUri ?? '') ?? null,
      mine: row.mine,
      byOwner: row.senderUri === chat.owner.url,
    })
  const says = ({ row, readout }: ShownRow<GroupMessageRow>): string => {
    if (readout.status === 'line') return sentence(row, readout.proven) ?? ''
    const from = nameOf(row.senderUri)
    if (readout.status !== 'ok' || readout.payload.type === 'retention') return t('messages.thread.newFrom', { name: from })
    return t('messages.thread.newFromSaying', { name: from, text: payloadLine(t, readout.payload) })
  }
  const line = (shown: GroupShown, previous?: GroupShown) => {
    if (shown.kind === 'row' && shown.row.event)
      return <EventLine kind={shown.row.event.kind} text={sentence(shown.row, shown.readout.status === 'line' && shown.readout.proven) ?? ''} />
    const sender = shown.kind === 'row' ? shown.row.senderUri : me
    const goesOn = previous?.kind === 'row' && !previous.row.event && previous.row.senderUri === sender
    return (
      <MessageBubble
        accepted
        canReact={state.forged.length === 0 && state.changed.length === 0}
        shown={shown}
        thread={thread}
        otherName={nameOf(sender)}
        remote={otherServerOf(sender, me) !== null}
        group={{ sender: people.get(sender) ?? null, first: !goesOn, people }}
      />
    )
  }

  return (
    <section className={styles.thread} aria-label={t('groupChats.label', { name })}>
      <header className={styles.threadHead}>
        {back}
        <GroupAvatar id={id} profile={profile} size={36} />
        <button type="button" className={`${styles.threadWho} ${styles.threadWhoButton}`} aria-haspopup="dialog" onClick={() => setDialog('members')}>
          <span className={styles.threadName}>{name}</span>
          <span className={styles.threadHandle}>
            {t('groupChats.members', { count: chat.memberCount })}
            {chat.muted && (
              <span role="img" aria-label={t('groupChats.muted')} className={styles.mutedMark}>
                <Icon name="bellOff" size={14} />
              </span>
            )}
          </span>
        </button>
        <Menu label={t('groupChats.thread.menu')} buttonClassName={styles.iconButton} trigger={<Icon name="more" />} items={menu} />
      </header>

      {/* What needs an answer stays in view above the thread. */}
      <div className={styles.notices}>
        <Warnings thread={thread} state={state} device={device} listed={listed} nameOf={nameOf} onAct={act} />
        {silent && (
          <div className={`${styles.banner} ${styles.silentServer}`} role="alert">
            <span>{messagingErrorText(state.error)}</span>
            <Button variant="secondary" size="sm" onClick={() => void thread.open()}>
              {t('app.retry')}
            </Button>
          </div>
        )}
        {failure}
      </div>
      <MessageScroller
        messages={state.messages}
        ready={state.status === 'ready'}
        onRead={() => void thread.markRead()}
        says={says}
        line={line}
        before={
          <>
            <p className={styles.e2eeNote}>
              <Icon name="lock" size={14} /> {t(acrossServers ? 'groupChats.thread.e2eeServers' : 'groupChats.thread.e2ee')}
            </p>
            {keeps && (
              <p className={styles.e2eeNote}>
                <Icon name="clock" size={14} /> {t('groupChats.thread.keeps', { time: keeps })}
              </p>
            )}
            {state.hasOlder && (
              <Button variant="secondary" size="sm" className={styles.older} disabled={state.olderStatus === 'loading'} onClick={() => void thread.loadOlder()}>
                {state.olderStatus === 'failed' ? t('app.retry') : t('messages.thread.older')}
              </Button>
            )}
            {state.status === 'failed' && <LoadState failed message={messagingErrorText(state.error)} onRetry={() => void thread.open()} />}
          </>
        }
        after={
          <>
            {state.refreshing && state.messages.length === 0 && <LoadState failed={false} onRetry={() => void thread.open()} />}
            {owner && state.status === 'ready' && state.members.length === 1 && (
              <div className={styles.groupAlone}>
                <p>{t('groupChats.thread.alone')}</p>
                <Button size="sm" onClick={() => setDialog('invite')}>
                  {t('groupChats.invite.title')}
                </Button>
              </div>
            )}
          </>
        }
      />

      <MessageComposer
        conversationId={id}
        onSend={(text, files, sticker) => thread.send(text, files, sticker)}
        disabledReason={
          state.forged.length > 0
            ? t('groupChats.thread.forged')
            : state.changed.length > 0
              ? t('messages.thread.acceptFirst', { name: listed([...new Set(state.changed.map((record) => nameOf(record.actor)))]) })
              : undefined
        }
      />

      <GroupMembersDialog
        open={dialog === 'members'}
        device={device.device}
        state={state}
        owner={owner}
        onRemove={(member) => thread.removeMember(member)}
        onInvite={() => setDialog('invite')}
        onClose={() => setDialog(null)}
      />
      <GroupInviteDialog open={dialog === 'invite'} device={device.device} members={state.members} onInvite={(who) => thread.invite(who)} onClose={() => setDialog(null)} />
      <GroupFormDialog open={dialog === 'edit'} id={id} current={profile} onSave={(next) => thread.rename(next)} onClose={() => setDialog(null)} />
      <LeaveDialog
        open={dialog === 'leave' || dialog === 'delete'}
        name={name}
        owner={owner}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          setDialog(null)
          act(() => (owner ? thread.deleteAll() : thread.leave()).then(toList))
        }}
      />
    </section>
  )
}

/** Before a member leaves the group, or its `owner` deletes it. */
function LeaveDialog({ name, owner, ...rest }: { open: boolean; name: string; owner?: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation()
  return (
    <ConfirmDialog
      {...rest}
      title={t(owner ? 'groupChats.thread.deleteTitle' : 'groupChats.thread.leaveTitle', { name })}
      confirmLabel={t(owner ? 'groupChats.thread.delete' : 'groupChats.thread.leave')}
    >
      <p>{t(owner ? 'groupChats.thread.deleteBody' : 'groupChats.thread.leaveBody')}</p>
    </ConfirmDialog>
  )
}

/** Why nothing goes out now: people the owner never let in, or whose keys changed. */
function Warnings({
  thread,
  state,
  device,
  listed,
  nameOf,
  onAct,
}: {
  thread: GroupThread
  state: GroupThreadState
  device: GroupDevice
  listed: (names: string[]) => string
  nameOf: (url: string) => string
  onAct: (work: () => Promise<void>) => void
}) {
  const { t } = useTranslation()
  const [accepting, setAccepting] = useState(false)
  // Each version of someone's keys is a question of its own, the newest
  // first: accepting what is shown accepts nothing that isn't.
  const newest = new Map<string, AccountRecord>()
  for (const record of [...state.changed, ...state.otherKeys])
    if (record.keyVersion > (newest.get(record.actor)?.keyVersion ?? 0)) newest.set(record.actor, record)
  const accept = (record: AccountRecord) => {
    setAccepting(true)
    return thread.acceptChangedKeys([record]).finally(() => setAccepting(false))
  }
  return (
    <>
      {state.forged.length > 0 && (
        <div className={styles.banner} data-warning="" role="alert">
          <b>{t('groupChats.thread.forgedTitle')}</b>
          <span>{t('groupChats.thread.forgedBody', { names: listed(state.forged.map(actorName)) })}</span>
        </div>
      )}
      {[...newest.values()].map((record) => {
        const now = state.members.find((member) => member.actor.url === record.actor)?.keyVersion
        return (
          <ChangedKeys
            key={`${record.keyVersion} ${record.actor}`}
            device={device.device}
            record={record}
            name={nameOf(record.actor)}
            other={record.keyVersion !== now}
            comparable={now === undefined || now <= record.keyVersion}
            disabled={accepting}
            onAccept={() => onAct(() => accept(record))}
          />
        )
      })}
    </>
  )
}
