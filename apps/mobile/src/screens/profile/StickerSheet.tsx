import { STICKER_LIMITS } from '@pletyvo/core/stickers'
import type { PackItem } from '@pletyvo/core/usePackForm'
import { Image } from 'expo-image'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { themed } from '../../theme/themed'
import { Button, IconButton } from '../../ui/Button'
import { LeftToSay } from '../../ui/Counted'
import { tellReader } from '../../ui/reader'
import { Sheet } from '../../ui/Sheet'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'

type Props = {
  items: PackItem[]
  /** The place of the sticker that is shown; -1 for none. */
  at: number
  open: boolean
  onClose: () => void
  /** Shows the one at another place. */
  onShow: (at: number) => void
  onCaption: (item: PackItem, caption: string) => void
  onMove: (from: number, to: number) => void
  onRemove: (at: number) => void
}

/** A sticker of the pack that one makes: its caption, its place among the others, and the way out of the pack. */
export function StickerSheet({ items, at, open, onClose, onShow, onCaption, onMove, onRemove }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const [removing, setRemoving] = useState(false)
  const item = items[at]
  const last = at === items.length - 1

  /** Captions are written one after another, without leaving the keyboard. */
  function goOn() {
    if (last) return onClose()
    onShow(at + 1)
    tellReader(`${t('stickers.one')}, ${at + 2} / ${items.length}`)
  }

  return (
    <Sheet
      title={t('stickers.one')}
      open={open}
      onClose={onClose}
      onClosed={() => {
        setRemoving(false)
        if (removing) onRemove(at)
      }}
      foot={<Button onPress={onClose}>{t('phone.done')}</Button>}
    >
      {item && (
        <>
          <Image source={{ uri: item.src }} contentFit="contain" style={styles.picture} />
          <TextField
            label={t('stickers.caption')}
            aside={<LeftToSay value={item.caption} max={STICKER_LIMITS.caption} />}
            value={item.caption}
            onChangeText={(caption) => onCaption(item, caption)}
            maxLength={STICKER_LIMITS.caption}
            returnKeyType={last ? 'done' : 'next'}
            submitBehavior={last ? 'blurAndSubmit' : 'submit'}
            onSubmitEditing={goOn}
          />
          {items.length > 1 && (
            <View style={styles.place}>
              <Text style={styles.words}>{t('phone.packs.place')}</Text>
              <IconButton icon="chevronLeft" label={t('stickers.earlier')} disabled={at === 0} onPress={() => onMove(at, at - 1)} />
              <LiveText style={styles.number}>{`${at + 1} / ${items.length}`}</LiveText>
              <IconButton icon="chevronRight" label={t('stickers.later')} disabled={last} onPress={() => onMove(at, at + 1)} />
            </View>
          )}
          <Button
            variant="secondary"
            icon="trash"
            onPress={() => {
              setRemoving(true)
              onClose()
            }}
          >
            {t('stickers.remove')}
          </Button>
        </>
      )}
    </Sheet>
  )
}

const useStyles = themed(() => ({
  picture: { width: 120, height: 120, alignSelf: 'center' },
  place: { flexDirection: 'row', alignItems: 'center' },
  words: { flex: 1 },
  number: { fontVariant: ['tabular-nums'] },
}))
