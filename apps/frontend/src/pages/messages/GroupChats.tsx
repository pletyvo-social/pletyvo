import type { Device } from '@pletyvo/core/e2ee/device'
import { groupDeviceOf } from '@pletyvo/core/e2ee/groupDevice'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { useGroupList } from '@pletyvo/core/messages/groupList'
import type { GroupThreadState } from '@pletyvo/core/messages/groupThread'
import { usePreviews, wantGroupPreview } from '@pletyvo/core/messages/previews'
import { formatListTime } from '@pletyvo/core/time'
import { actorName } from '@pletyvo/core/views'
import type { GroupChat } from '@pletyvo/types'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Icon } from '../../components/Icon'
import { LoadState } from '../../components/LoadState'
import { GroupAvatar } from './GroupAvatar'
import { GroupFormDialog } from './GroupFormDialog'
import { groupPreviewLine, shownProfile } from './groupText'
import { GroupThreadView } from './GroupThreadView'
import { ListFrame } from './ListFrame'
import styles from './Messages.module.css'

const pathOf = (id: string) => `/messages/${id}?list=groups`

/** The person's group chats, and the one that is open. */
export function GroupChats({ device, id }: { device: Device; id?: string }) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const groups = groupDeviceOf(device)
  const list = useGroupList(groups)
  const previews = usePreviews()
  const [creating, setCreating] = useState(false)
  const locale = i18n.resolvedLanguage ?? 'en'
  const open = list.items.find((chat) => chat.id === id)

  useEffect(() => {
    for (const chat of list.items) if (chat.state === 'member') wantGroupPreview(chat, groups)
  }, [list.items, groups])

  return (
    <>
      <ListFrame tab="groups" newLabel={t('groupChats.new')} onNew={() => setCreating(true)}>
        <div className={styles.listBody} role="tabpanel">
          {list.status === 'loading' && <LoadState failed={false} onRetry={list.retry} />}
          {list.status === 'failed' && <LoadState failed message={messagingErrorText(list.error)} onRetry={list.retry} />}
          {list.status === 'ready' && list.items.length === 0 && (
            <div className={styles.empty}>
              <b>{t('groupChats.emptyTitle')}</b>
              <span>{t('groupChats.emptyHint')}</span>
            </div>
          )}
          {list.items.length > 0 && (
            <ul className={styles.rows}>
              {list.items.map((chat) => (
                <li key={chat.id}>
                  <GroupRow
                    chat={chat}
                    profile={list.profiles.get(chat.id) ?? null}
                    line={
                      chat.state === 'invited'
                        ? t('groupChats.invitation.line', { name: actorName(chat.owner) })
                        : (groupPreviewLine(t, previews.get(chat.id), chat.owner.url) ?? t('groupChats.members', { count: chat.memberCount }))
                    }
                    selected={chat.id === id}
                    locale={locale}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </ListFrame>
      {id ? (
        <GroupThreadView
          key={id}
          device={groups}
          id={id}
          inList={open}
          known={open ? shownProfile(open, list.profiles.get(open.id) ?? null) : null}
          reloadList={list.reload}
        />
      ) : (
        <div className={styles.pick}>
          <p>{t('groupChats.pick')}</p>
        </div>
      )}
      <GroupFormDialog
        open={creating}
        current={null}
        onSave={async (profile) => {
          const chat = await groups.create(profile)
          list.reload()
          void navigate(pathOf(chat.id))
        }}
        onClose={() => setCreating(false)}
      />
    </>
  )
}

function GroupRow({
  chat,
  profile,
  line,
  selected,
  locale,
}: {
  chat: GroupChat
  profile: GroupThreadState['profile']
  line: string
  selected: boolean
  locale: string
}) {
  const { t } = useTranslation()
  const unread = chat.unreadCount
  return (
    <Link
      to={pathOf(chat.id)}
      className={styles.row}
      aria-current={selected ? 'page' : undefined}
      data-unread={unread > 0 || chat.state === 'invited' || undefined}
    >
      <GroupAvatar id={chat.id} profile={shownProfile(chat, profile)} size={44} />
      <span className={styles.rowMain}>
        <span className={styles.rowTop}>
          <b className={styles.rowName}>{profile?.name ?? t('groupChats.unnamed')}</b>
          <span className={styles.rowTime}>
            {chat.muted && <Icon name="bellOff" size={14} className={styles.mutedMark} role="img" aria-hidden={undefined} aria-label={t('groupChats.muted')} />}{' '}
            {formatListTime(chat.lastMessageAt, locale)}
          </span>
        </span>
        <span className={styles.rowBottom}>
          <span className={styles.rowPreview}>{line}</span>
          {unread > 0 && (
            <span className={styles.unread} data-muted={chat.muted || undefined}>
              <span aria-hidden="true">{unread > 99 ? '99+' : unread}</span>
              <span className="visually-hidden">{t('nav.unread', { count: unread })}</span>
            </span>
          )}
        </span>
      </span>
    </Link>
  )
}
