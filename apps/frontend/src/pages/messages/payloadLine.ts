import { previewOf, videoInfo } from '@pletyvo/core/messages/files'
import type { Preview } from '@pletyvo/core/messages/previews'
import type { MessagePayload, RetentionPayload } from '@pletyvo/e2ee'
import type { TFunction } from 'i18next'
import { messagePlainText } from '../../lib/messages/markdown'

/** The same place for one that says nothing here: not read yet, not checked until new keys are accepted, or never. */
export const unreadLine = (t: TFunction, status: Preview['readout']['status']): string =>
  t(status === 'waiting' ? 'messages.list.encrypted' : status === 'unverified' ? 'messages.list.unverified' : 'messages.list.unreadable')

/** What a message says, without its Markdown, or what it brings instead: for the list, and for screen readers. */
export function payloadLine(t: TFunction, payload: Exclude<MessagePayload, RetentionPayload>): string {
  if (payload.type === 'sticker') return t('stickers.one')
  const text = messagePlainText(payload.text)
  if (text) return text
  const files = payload.attachments.filter((file) => previewOf(file) === null)
  const video = files.length === 1 && videoInfo(files[0])
  if (video) return t(video.round ? 'messages.round.title' : 'messages.video.one')
  return t('messages.list.files', { count: files.length })
}
