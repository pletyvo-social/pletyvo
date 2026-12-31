import { EMOJI_GROUPS, HANDS } from '@pletyvo/core/emoji'
import { MyProfileContext } from '@pletyvo/core/myProfile'
import { useEmojiPicker } from '@pletyvo/core/useEmojiPicker'
import { FlashList, type FlashListRef, type ListRenderItem } from '@shopify/flash-list'
import { type ReactNode, type Ref, use, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableInstance, Text as PlainText, type TextInputInstance, View } from 'react-native'
import { IN_MARK, useGrowth } from '../theme/growth'
import { radius, space, TOUCH } from '../theme/sizes'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { emojiList } from './emojiLists'
import { Icon } from './Icon'
import { useRoomBelow } from './PageScroll'
import { PickerTab, PickerTabs } from './PickerTabs'
import { SearchField } from './SearchField'
import { spoken } from './spoken'
import { Text } from './Text'
import { useLead } from './useLead'

type Shown = { emoji: string; name: string }

type Props = {
  onPick: (emoji: string) => void
  /** The search, where it begins. */
  start?: Ref<TextInputInstance>
}

/** As many beside each other as most phones have room for. */
const ROW = 7

/**
 * Every emoji, by group, with the recent ones first, a search over their
 * names and a skin tone that this phone keeps. `onPick` gets the one that is
 * tapped, in that tone.
 */
export function EmojiGrid({ onPick, start }: Props) {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const language = i18n.language === 'uk' ? 'uk' : 'en'
  const lists = useMemo(() => ({ list: emojiList(language), english: language === 'en' ? undefined : emojiList('en') }), [language])
  const { shown, tab, openTab, query, setQuery, tone, chooseTone, picked } = useEmojiPicker(
    lists,
    use(MyProfileContext)?.profile.username,
    // Fewer recent ones than a row would open on an all but empty grid.
    { still: true, enough: ROW },
  )
  const [choosingTone, setChoosingTone] = useState(false)
  const lead = useLead()
  const hand = useRef<PressableInstance>(null)
  const grid = useRef<FlashListRef<Shown>>(null)
  const toTop = () => grid.current?.scrollToOffset({ offset: 0, animated: false })
  // The tabs, and a few rows of what is found.
  const askForRoom = useRoomBelow(220)

  const cell = TOUCH * useGrowth()
  const [across, setAcross] = useState(ROW)

  // The cells stay as they are while whoever has the grid writes: there are fifty in view.
  const pick = useRef<(emoji: string) => void>(undefined)
  useLayoutEffect(() => {
    pick.current = (emoji) => {
      picked(emoji)
      onPick(emoji)
    }
  })
  const draw: ListRenderItem<Shown> = useCallback(
    ({ item }) => <Emoji {...item} side={cell} onPress={() => pick.current?.(item.emoji)} />,
    [cell],
  )

  const tabOf = (id: number | 'recent', name: string, picture: ReactNode) => (
    <PickerTab
      key={id}
      name={name}
      selected={!query && tab === id}
      onPress={() => {
        openTab(id)
        toTop()
      }}
    >
      {picture}
    </PickerTab>
  )

  return (
    <View style={styles.picker}>
      <View style={styles.top}>
        <SearchField
          ref={start}
          label={t('picker.searchEmoji')}
          value={query}
          onFocus={() => askForRoom(true)}
          onBlur={() => askForRoom(false)}
          onChangeText={(words) => {
            setQuery(words)
            toTop()
          }}
        />
        <Pressable
          ref={hand}
          {...spoken('button', { expanded: choosingTone })}
          accessibilityLabel={t('picker.tone')}
          style={({ pressed }) => [styles.hand, pressed && pressedStyle]}
          onPress={() => setChoosingTone((open) => !open)}
        >
          <Picture emoji={HANDS[tone]} size={22} />
        </Pressable>
      </View>
      {choosingTone && (
        <View accessibilityRole="radiogroup" accessibilityLabel={t('picker.tone')} style={styles.tones}>
          {HANDS.map((emoji, n) => (
            <Pressable
              key={emoji}
              {...spoken('radio', { checked: n === tone })}
              accessibilityLabel={n ? (t('picker.tones', { returnObjects: true }) as string[])[n - 1] : t('picker.toneNone')}
              style={({ pressed }) => [styles.hand, n === tone && styles.selected, pressed && pressedStyle]}
              onPress={() => {
                chooseTone(n)
                setChoosingTone(false)
                lead(() => hand.current)
              }}
            >
              <Picture emoji={emoji} size={22} />
            </Pressable>
          ))}
        </View>
      )}
      <PickerTabs label={t('picker.emoji')}>
        {tabOf('recent', t('picker.recent'), <Icon name="clock" size={20} />)}
        {EMOJI_GROUPS.map(([group, emoji]) => tabOf(group, t(`picker.groups.${group}`), <Picture emoji={emoji} size={20} />))}
      </PickerTabs>
      <View
        testID="emoji grid"
        style={styles.grid}
        onLayout={({ nativeEvent }) => setAcross(Math.max(1, Math.floor(nativeEvent.layout.width / cell)))}
      >
        <FlashList
          ref={grid}
          data={shown}
          renderItem={draw}
          keyExtractor={({ emoji }) => emoji}
          numColumns={across}
          maintainVisibleContentPosition={{ disabled: true }}
          ListEmptyComponent={
            <Text size="small" tone="muted">
              {t(query.trim() ? 'picker.noEmoji' : 'picker.noRecent')}
            </Text>
          }
          // The page around it scrolls too: Android asks which of the two is meant.
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        />
      </View>
    </View>
  )
}

/** One that can be picked. */
function Emoji({ emoji, name, side, onPress }: Shown & { side: number; onPress: () => void }) {
  return (
    <Pressable
      testID="emoji"
      accessibilityRole="button"
      accessibilityLabel={name}
      style={({ pressed }) => [{ height: side, alignItems: 'center', justifyContent: 'center' }, pressed && pressedStyle]}
      onPress={onPress}
    >
      <Picture emoji={emoji} size={28} />
    </Pressable>
  )
}

/** An emoji as a picture: what it stands for is said where it is. */
export function Picture({ emoji, size }: { emoji: string; size: number }) {
  return (
    <PlainText
      maxFontSizeMultiplier={IN_MARK}
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ fontSize: size, color: '#000' }}
    >
      {emoji}
    </PlainText>
  )
}

const useStyles = themed((color) => ({
  picker: { gap: space[2] },
  top: { flexDirection: 'row', alignItems: 'center', gap: space[1] },
  tones: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  hand: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, borderCurve: 'continuous' },
  selected: { backgroundColor: color.selected },
  grid: { height: 232 },
}))
