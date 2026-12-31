import { QUICK_REACTIONS } from '@pletyvo/core/emoji'
import type { ReactionCount } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type StyleProp, type TextInputInstance, View, type ViewStyle } from 'react-native'
import { IN_MARK, useLow } from '../theme/growth'
import { radius, space, TOUCH } from '../theme/sizes'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { EmojiGrid, Picture } from './EmojiGrid'
import { Icon } from './Icon'
import { Text } from './Text'
import { useLead } from './useLead'

type ChipsProps = {
  items: ReactionCount[]
  /** Gives this emoji, or takes it back. Without it none are taken here, and the reactions only show. */
  onToggle?: (emoji: string) => void
  /** Shows who reacted. */
  onWho: () => void
  style?: StyleProp<ViewStyle>
}

/** The reactions under a comment or a message: each emoji with how many gave it, one's own marked. Held, they tell who reacted. */
export function ReactionChips({ items, onToggle, onWho, style }: ChipsProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { minHeight, hitSlop } = useLow(30)
  if (items.length === 0) return null
  return (
    <View accessibilityLabel={t('reactions.title')} style={[styles.chips, style]}>
      {items.map(({ emoji, count, mine }) => (
        <Pressable
          key={emoji}
          accessibilityRole="button"
          accessibilityLabel={t('reactions.chip', { emoji, count })}
          accessibilityState={{ selected: mine }}
          accessibilityActions={[{ name: 'longpress', label: t('reactions.who') }]}
          onAccessibilityAction={onWho}
          onPress={() => (onToggle ? onToggle(emoji) : onWho())}
          onLongPress={onWho}
          hitSlop={hitSlop}
          style={({ pressed }) => [styles.chip, { minHeight }, pressed && pressedStyle]}
        >
          <View style={[styles.pill, { minHeight }, mine && styles.mine]}>
            <Picture emoji={emoji} size={15} />
            <Text size="tiny" weight="strong" tone={mine ? 'text' : 'muted'} maxFontSizeMultiplier={IN_MARK} style={styles.count}>
              {count}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  )
}

type QuickProps = {
  /** One's own reaction. */
  current: string | null
  onPick: (emoji: string) => void
  /** Shows every emoji elsewhere; without it they take the place of the row. */
  onExpand?: () => void
}

/** The six quick reactions, and an arrow to every emoji. */
export function QuickReactions({ current, onPick, onExpand }: QuickProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const [all, setAll] = useState(false)
  const lead = useLead()
  const search = useRef<TextInputInstance>(null)
  if (all) return <EmojiGrid start={search} onPick={onPick} />
  function expand() {
    setAll(true)
    lead(() => search.current)
  }
  return (
    <View style={styles.quick}>
      {QUICK_REACTIONS.map((emoji) => (
        <Pressable
          key={emoji}
          accessibilityRole="button"
          accessibilityLabel={emoji}
          accessibilityState={{ selected: emoji === current }}
          onPress={() => onPick(emoji)}
          style={({ pressed }) => [styles.each, emoji === current && styles.current, pressed && pressedStyle]}
        >
          <Picture emoji={emoji} size={28} />
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('reactions.more')}
        onPress={onExpand ?? expand}
        style={({ pressed }) => [styles.each, pressed && pressedStyle]}
      >
        <Icon name="chevronDown" size={22} color="text-muted" />
      </Pressable>
    </View>
  )
}

const useStyles = themed((color) => ({
  chips: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space[1] },
  // The room to the next one belongs to it.
  chip: { minWidth: TOUCH, paddingRight: space[1] },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[1],
    paddingHorizontal: space[2],
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.pill,
    backgroundColor: color.surface,
  },
  mine: { borderColor: color.primary, backgroundColor: color.selected },
  count: { fontVariant: ['tabular-nums'] },
  // They share the width: seven of a finger's size are wider than a small phone.
  quick: { flexDirection: 'row' },
  each: { flex: 1, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  current: { backgroundColor: color.selected },
}))
