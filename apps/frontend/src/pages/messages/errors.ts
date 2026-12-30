import { ApiError, errorText } from '@pletyvo/api-client/api'
import { ForgedRecordError, KeysChangedError, OwnKeysReplacedError } from '@pletyvo/core/e2ee/device'
import { ForgedRosterError, MembershipChangedError, NoGroupNameError } from '@pletyvo/core/e2ee/groupDevice'
import { VideoError } from '@pletyvo/core/messages/video'
import { E2eeError } from '@pletyvo/e2ee'
import type { ConversationState } from '@pletyvo/types'
import i18n from '../../i18n'

/*
 * What to tell people when something about messages fails: the error codes
 * of the API (apps/backend/docs/openapi.yaml), in the app's language.
 */

const CODES: Record<string, string> = {
  GROUP_CHAT_STALE: 'groupChats.errors.stale',
  GROUP_CHAT_UNAVAILABLE: 'groupChats.errors.unavailable',
  GROUP_CHAT_FULL: 'groupChats.errors.full',
  GROUP_CHAT_MEMBER_EXISTS: 'groupChats.errors.memberExists',
  STICKER_UNAVAILABLE: 'stickers.locked',
  E2EE_SETUP_REQUIRED: 'messages.errors.setupRequired',
  PROFILE_NOT_FOUND: 'messages.errors.nobody',
  ACTOR_NOT_FOUND: 'messages.errors.nobody',
  SERVER_UNREACHABLE: 'messages.errors.unreachable',
  MESSAGES_PROFILE_NOT_FEDERATED: 'messages.errors.notFederated',
  CHAT_REQUEST_LIMIT: 'messages.errors.requestLimit',
  CHAT_REQUEST_NO_FILES: 'messages.errors.requestNoFiles',
  CHAT_RETENTION_REQUEST: 'messages.errors.retentionRequest',
  MESSAGES_BLOCKED_BY_YOU: 'messages.errors.blockedByYou',
  ATTACHMENT_UNAVAILABLE: 'messages.errors.attachmentUnavailable',
  ATTACHMENT_TOO_LARGE: 'messages.errors.tooLarge',
  TOO_MANY_REQUESTS: 'messages.errors.slowDown',
  E2EE_KEY_VERSION_STALE: 'messages.errors.stale',
  E2EE_KEY_VERSION_CONFLICT: 'messages.errors.ownKeysReplaced',
}

/** `remote`: the other person is on another server. `typedServer`: that server, when its address was typed just now and may be wrong. */
export function messagingErrorText(error: unknown, { remote = false, typedServer }: { remote?: boolean; typedServer?: string } = {}): string {
  const t = i18n.t.bind(i18n) as (key: string) => string
  if (error instanceof KeysChangedError) return t('messages.errors.keysChanged')
  if (error instanceof ForgedRecordError) return t('messages.errors.forged')
  if (error instanceof ForgedRosterError) return t('groupChats.errors.forged')
  if (error instanceof MembershipChangedError)
    return t(`groupChats.errors.${error.state === 'member' ? 'joined' : 'invitedAgain'}${error.own ? 'Own' : ''}`)
  if (error instanceof NoGroupNameError) return t('groupChats.errors.noName')
  if (error instanceof OwnKeysReplacedError) return t('messages.errors.ownKeysReplaced')
  if (error instanceof VideoError) return t(`messages.errors.${error.problem}`)
  if (error instanceof E2eeError) return t(error.code === 'file_too_large' ? 'messages.errors.tooLarge' : 'messages.errors.encryption')
  if (error instanceof ApiError) {
    if (error.code === 'E2EE_NOT_AVAILABLE') return t(remote ? 'messages.errors.notAvailableRemote' : 'messages.errors.notAvailable')
    if (error.code === 'SERVER_UNREACHABLE' && typedServer) return i18n.t('messages.errors.unreachableTyped', { server: typedServer })
    if (error.status === 429) return t('messages.errors.slowDown')
    const key = CODES[error.code]
    if (key) return t(key)
  }
  return errorText(error)
}

/**
 * Why the composer takes no files in a conversation in `state`, or
 * nothing when it takes them: the server takes files into a request from
 * neither of the two until it is accepted.
 */
export function noFilesText(state: ConversationState): string | undefined {
  const t = i18n.t.bind(i18n) as (key: string) => string
  if (state === 'request_sent') return t('messages.errors.requestNoFiles')
  if (state === 'request_received' || state === 'declined') return t('messages.request.noFiles')
  return undefined
}

/** Whether `error` says the person's own profile is hidden from other servers (a link to the setting helps). */
export const isNotFederated = (error: unknown) => error instanceof ApiError && error.code === 'MESSAGES_PROFILE_NOT_FEDERATED'
