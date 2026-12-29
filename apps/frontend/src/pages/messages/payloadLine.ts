import type { MessagePayload, RetentionPayload } from '@pletyvo/e2ee'
import type { TFunction } from 'i18next'
import { previewOf } from '../../lib/messages/files'
import { messagePlainText } from '../../lib/messages/markdown'
import type { Preview } from '../../lib/messages/previews'

/** The same place for one that says nothing here: not read yet, not checked until new keys are accepted, or never. */
export const unreadLine = (t: TFunction, status: Preview['readout']['status']): string =>
  t(status === 'waiting' ? 'messages.list.encrypted' : status === 'unverified' ? 'messages.list.unverified' : 'messages.list.unreadable')

/** What a message says, without its Markdown, or what it brings instead: for the list, and for screen readers. */
export function payloadLine(t: TFunction, payload: Exclude<MessagePayload, RetentionPayload>): string {
  if (payload.type === 'sticker') return t('stickers.one')
  const files = payload.attachments.filter((file) => previewOf(file) === null).length
  return messagePlainText(payload.text) || t('messages.list.files', { count: files })
}
