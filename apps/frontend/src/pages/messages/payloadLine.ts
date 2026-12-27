import type { MessagePayload, RetentionPayload } from '@pletyvo/e2ee'
import type { TFunction } from 'i18next'
import { previewOf } from '../../lib/messages/files'
import { messagePlainText } from '../../lib/messages/markdown'

/** What a message says, without its Markdown, or what it brings instead: for the list, and for screen readers. */
export function payloadLine(t: TFunction, payload: Exclude<MessagePayload, RetentionPayload>): string {
  if (payload.type === 'sticker') return t('stickers.one')
  const files = payload.attachments.filter((file) => previewOf(file) === null).length
  return messagePlainText(payload.text) || t('messages.list.files', { count: files })
}
