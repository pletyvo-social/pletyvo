import { errorText } from '@pletyvo/api-client/api'
import { MyProfileContext } from '@pletyvo/core/myProfile'
import { useStickerPicker } from '@pletyvo/core/useStickerPicker'
import type { Sticker } from '@pletyvo/types'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { Image } from 'expo-image'
import { use, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { open } from '../shell/open'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { Icon } from './Icon'
import { LoadState } from './LoadState'
import { useRoomBelow } from './PageScroll'
import { PickerTab, PickerTabs } from './PickerTabs'
import { Row } from './Row'
import { SearchField } from './SearchField'
import { Text } from './Text'

type Props = {
  onPick: (sticker: Sticker) => void
  /** The slug of the group whose page this is on: its packs are offered too. */
  group?: string
  /** Says that a sticker tells whose its pack is: where one writes as someone else than oneself. */
  warn?: boolean
}

/** The stickers one can send, by pack, with the recent ones first and a search over the packs and captions. */
export function StickerGrid({ onPick, group, warn = false }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { status, error, retry, packs, shown, tab, openTab, query, setQuery, picked } = useStickerPicker(
    use(MyProfileContext)?.profile.username,
    group,
  )
  const grid = useRef<FlashListRef<Sticker>>(null)
  const toTop = () => grid.current?.scrollToOffset({ offset: 0, animated: false })
  // The tabs, and a few rows of what is found.
  const askForRoom = useRoomBelow(220)
  /** Four, and more where a phone lies on its side. */
  const [across, setAcross] = useState(4)

  if (status !== 'ready') {
    return (
      <View style={styles.wait}>
        <LoadState failed={status === 'failed'} message={status === 'failed' ? errorText(error) : undefined} onRetry={retry} />
      </View>
    )
  }
  const openAtTop = (id: string) => {
    openTab(id)
    toTop()
  }

  return (
    <View style={styles.picker}>
      <SearchField
        label={t('stickers.search')}
        value={query}
        onFocus={() => askForRoom(true)}
        onBlur={() => askForRoom(false)}
        onChangeText={(words) => {
          setQuery(words)
          toTop()
        }}
      />
      {warn && (
        <Text size="small" tone="muted">
          {t('stickers.warning')}
        </Text>
      )}
      <PickerTabs label={t('picker.stickers')}>
        <PickerTab name={t('stickers.recent')} selected={!query && tab === 'recent'} onPress={() => openAtTop('recent')}>
          <Icon name="clock" size={20} />
        </PickerTab>
        {packs.map(({ id, name, stickers: [first] }) => (
          <PickerTab key={id} name={name} selected={!query && tab === id} onPress={() => openAtTop(id)}>
            {first ? (
              <Image source={{ uri: first.smallUrl }} contentFit="contain" style={styles.cover} />
            ) : (
              <Text size="small" numberOfLines={1}>
                {name}
              </Text>
            )}
          </PickerTab>
        ))}
      </PickerTabs>
      <View style={styles.grid} onLayout={({ nativeEvent }) => setAcross(Math.max(4, Math.floor(nativeEvent.layout.width / 100)))}>
        <FlashList
          ref={grid}
          data={shown}
          renderItem={({ item }) => (
            <Pressable
              testID="sticker"
              accessibilityRole="button"
              accessibilityLabel={item.caption || t('stickers.one')}
              style={({ pressed }) => [styles.sticker, pressed && pressedStyle]}
              onPress={() => {
                picked(item)
                onPick(item)
              }}
            >
              <Image source={{ uri: item.smallUrl }} recyclingKey={item.id} contentFit="contain" style={styles.picture} />
            </Pressable>
          )}
          keyExtractor={({ id }) => id}
          numColumns={across}
          maintainVisibleContentPosition={{ disabled: true }}
          ListEmptyComponent={
            <Text size="small" tone="muted">
              {t('stickers.empty')}
            </Text>
          }
          // The page around it scrolls too: Android asks which of the two is meant.
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        />
      </View>
      <Row
        role="link"
        color="link"
        label={t('stickers.mine')}
        onPress={() => open('/me/stickers')}
        end={<Icon name="chevronRight" size={18} color="link" />}
      />
    </View>
  )
}

const useStyles = themed(() => ({
  picker: { gap: space[2] },
  // As high as the grid with what is around it: the page isn't to jump once they are here.
  wait: { minHeight: 340, justifyContent: 'center' },
  cover: { width: 32, height: 32 },
  grid: { height: 232 },
  sticker: { aspectRatio: 1, padding: space[1] },
  picture: { flex: 1 },
}))
