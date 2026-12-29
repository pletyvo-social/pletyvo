import type { AccountRecord } from '@pletyvo/e2ee'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from '../../components/Button'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { LoadState } from '../../components/LoadState'
import { Menu, type MenuEntry } from '../../components/Menu'
import { ApiError } from '../../lib/api'
import { setShownConversation, useThread } from '../../lib/messages/chatThread'
import type { GroupDevice } from '../../lib/e2ee/groupDevice'
import type { GroupMessageRow } from '../../lib/messages/groupApi'
import { type GroupShown, type GroupThread, groupThreadOf, type GroupThreadState } from '../../lib/messages/groupThread'
import { refreshUnreadMessages } from '../../lib/messages/unread'
import { actorName } from '../../lib/views'
import { messagingErrorText } from './errors'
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

/** One group chat: its header, what's said in it, and the field to answer; or the invitation to it. */
export function GroupThreadView({ device, id, reloadList }: { device: GroupDevice; id: string; reloadList: () => void }) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const thread = useMemo(() => groupThreadOf(id, device), [id, device])
  const state: GroupThreadState = useThread(thread, false)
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
  const back = (
    <Link to={GROUPS_PATH} className={styles.back} aria-label={t('groupChats.back')}>
      <Icon name="chevronLeft" />
    </Link>
  )

  if (!chat) {
    const gone = state.error instanceof ApiError && state.error.code === 'GROUP_CHAT_UNAVAILABLE'
    return (
      <section className={styles.thread}>
        {gone ? (
          <div className={styles.invitation} role="alert">
            <p>{messagingErrorText(state.error)}</p>
            <Link to={GROUPS_PATH}>{t('groupChats.back')}</Link>
          </div>
        ) : (
          <LoadState failed={state.status === 'failed'} message={messagingErrorText(state.error)} onRetry={() => void thread.open()} />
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

  const owner = chat.owner.url === device.device.actor
  const act = (work: () => Promise<void>) => {
    setActionError(null)
    work().catch(setActionError)
  }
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
    const sender = shown.kind === 'row' ? shown.row.senderUri : device.device.actor
    const goesOn = previous?.kind === 'row' && !previous.row.event && previous.row.senderUri === sender
    return (
      <MessageBubble
        accepted
        canReact={state.forged.length === 0 && state.changed.length === 0}
        shown={shown}
        thread={thread}
        otherName={nameOf(sender)}
        remote={false}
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
              <Icon name="lock" size={14} /> {t('groupChats.thread.e2ee')}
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
      <ConfirmDialog
        open={dialog === 'leave' || dialog === 'delete'}
        title={t(owner ? 'groupChats.thread.deleteTitle' : 'groupChats.thread.leaveTitle', { name })}
        confirmLabel={t(owner ? 'groupChats.thread.delete' : 'groupChats.thread.leave')}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          setDialog(null)
          act(() => (owner ? thread.deleteAll() : thread.leave()).then(toList))
        }}
      >
        <p>{t(owner ? 'groupChats.thread.deleteBody' : 'groupChats.thread.leaveBody')}</p>
      </ConfirmDialog>
    </section>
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
