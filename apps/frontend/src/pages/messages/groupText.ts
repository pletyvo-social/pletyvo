import type { GroupProfile } from '@pletyvo/e2ee'
import type { TFunction } from 'i18next'
import type { GroupChat, GroupEvent } from '../../lib/messages/groupApi'
import type { Preview } from '../../lib/messages/previews'
import { type ActorSummary, actorName } from '../../lib/views'
import { payloadLine } from './payloadLine'

const nameOf = (actor: ActorSummary | null) => (actor ? actorName(actor) : '?')

/** A stranger's invitation comes without its picture: nobody asked to see it. */
export const shownProfile = (chat: GroupChat, profile: GroupProfile | null): GroupProfile | null =>
  profile && chat.state === 'invited' && !chat.invite?.fromFriend ? { ...profile, avatar: null } : profile

/**
 * What a line about the group says. `proven`: whoever went, or removed
 * someone, signed it; else only that they are gone is told, not who did it.
 */
export function eventSentence(
  t: TFunction,
  { event, proven, sender, subject, mine, byOwner }: {
    event: GroupEvent
    proven: boolean
    sender: ActorSummary | null
    /** Whom the owner removed. */
    subject: ActorSummary | null
    mine: boolean
    /** The sender owns the group. */
    byOwner: boolean
  },
): string {
  const name = nameOf(sender)
  switch (event.kind) {
    case 'created':
      return mine ? t('groupChats.event.createdByMe') : t('groupChats.event.created', { name })
    case 'joined':
      return mine ? t('groupChats.event.joinedMe') : t('groupChats.event.joined', { name })
    case 'left':
      return t(proven ? 'groupChats.event.left' : 'groupChats.event.gone', { name })
    case 'removed': {
      const removed = nameOf(subject)
      if (!proven) return t('groupChats.event.gone', { name: removed })
      return mine ? t('groupChats.event.removedByMe', { name: removed }) : t('groupChats.event.removed', { name: removed, owner: name })
    }
    case 'renamed':
      return mine ? t('groupChats.event.renamedByMe') : t('groupChats.event.renamed', { name })
    case 'new_keys':
      if (!byOwner) return t('groupChats.event.newKeys', { name })
      return mine ? t('groupChats.event.ownerNewKeysMe') : t('groupChats.event.ownerNewKeys', { name })
  }
}

/** The line under a group in the list: what was said or happened last, by whom. Null when it isn't known. */
export function groupPreviewLine(t: TFunction, preview: Preview | undefined, ownerUrl: string): string | null {
  // Its time is up: the server deletes it within a minute.
  if (!preview?.group || (preview.expiresAt !== null && Date.parse(preview.expiresAt) <= Date.now())) return null
  const { readout, mine, group } = preview
  const { sender, subject, event } = group
  if (readout.status === 'line')
    return event && eventSentence(t, { event, proven: readout.proven, sender, subject, mine, byOwner: sender?.url === ownerUrl })
  let text: string
  if (readout.status === 'ok') text = readout.payload.type === 'retention' ? '' : payloadLine(t, readout.payload)
  else if (readout.status === 'deleted') text = t('messages.bubble.deleted')
  else text = t(readout.status === 'waiting' ? 'messages.list.encrypted' : 'messages.list.unreadable')
  return mine ? t('messages.list.mine', { text }) : `${nameOf(sender)}: ${text}`
}
