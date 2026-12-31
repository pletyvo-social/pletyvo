import { stickerImage, type StickerRef } from '@pletyvo/core/stickers'
import type { Sticker } from '@pletyvo/types'
import { Image } from 'expo-image'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Text } from '../../ui/Text'

type Props = {
  item: Sticker | StickerRef
  /** Who sent it, by their address: their server has it. */
  sender?: string
  /** In points. */
  size?: number
}

/** A sticker in a post, a comment or a message, as long as its picture is there. */
export function SentSticker({ item, sender, size = 160 }: Props) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState('')
  const address = 'url' in item ? item.url : stickerImage(item.id, sender)
  if (!address || failed === address) {
    return (
      <Text size="small" tone="muted">
        {t('stickers.removed')}
      </Text>
    )
  }
  return (
    <Image
      accessible
      accessibilityRole="image"
      accessibilityLabel={item.caption || t('stickers.one')}
      source={{ uri: address }}
      onError={() => setFailed(address)}
      contentFit="contain"
      style={{ width: size, height: size }}
    />
  )
}
