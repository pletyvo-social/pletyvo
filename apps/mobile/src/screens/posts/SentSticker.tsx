import { stickerImage, type StickerRef } from '@pletyvo/core/stickers'
import type { Sticker } from '@pletyvo/types'
import { Image } from 'expo-image'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet } from 'react-native'
import { pressedStyle } from '../../ui/Button'
import { Sheet } from '../../ui/Sheet'
import { Text } from '../../ui/Text'
import { Beside, LOOKED_AT, usePackSheet } from '../profile/PackSheet'

type Props = {
  item: Sticker | StickerRef
  /** Who sent it, by their address: their server has it. */
  sender?: string
  /** In points. */
  size?: number
  /** One sent it oneself, or is about to: it is only a picture. */
  mine?: boolean
}

/** A sticker in a post, a comment or a message, as long as its picture is there. It opens its pack, unless it is `mine`. */
export function SentSticker({ item, sender, size = 160, mine = false }: Props) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState('')
  const [alone, setAlone] = useState(false)
  const pack = usePackSheet()
  const address = 'url' in item ? item.url : stickerImage(item.id, sender)
  if (!address || failed === address) {
    return (
      <Text size="small" tone="muted">
        {t('stickers.removed')}
      </Text>
    )
  }

  const name = item.caption || t('stickers.one')
  const picture = (side: number) => (
    <Image
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      source={{ uri: address }}
      onError={() => setFailed(address)}
      contentFit="contain"
      style={{ width: side, height: side }}
    />
  )
  if (mine) return picture(size)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={name}
        onPress={() => (sender ? setAlone(true) : pack.show({ path: `/stickers/${item.id}`, sticker: { id: item.id, picture: picture(LOOKED_AT) } }))}
        style={({ pressed }) => [styles.sticker, pressed && pressedStyle]}
      >
        {picture(size)}
      </Pressable>
      {pack.sheet}
      {sender && (
        <Sheet title={t('stickers.one')} open={alone} onClose={() => setAlone(false)}>
          <Beside picture={picture(LOOKED_AT)}>
            <Text>{t('stickers.remote')}</Text>
          </Beside>
        </Sheet>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  sticker: { alignSelf: 'flex-start' },
})
