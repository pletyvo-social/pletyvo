import type { ThemeToken } from '@pletyvo/core/themes'
import type { ReactNode, Ref } from 'react'
import { Pressable, type PressableInstance, View, type ViewProps } from 'react-native'
import { IN_BUTTON, useStacked } from '../theme/growth'
import { radius, space, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { Icon, type IconName } from './Icon'
import { type Role, spoken } from './spoken'
import { Text } from './Text'

type LineProps = {
  label: string
  /** Under the label. */
  hint?: string
  icon?: IconName
  /** Of the label and the icon. */
  color?: ThemeToken
  /** After the words, or below them when the text is very large: a box, a switch, a value. */
  mark?: ReactNode
  /** Always at the end: an arrow. */
  end?: ReactNode
}

/** The look of a line in a list. A screen reader gets its words from what the line is part of. */
export function Line({ label, hint, icon, color = 'text', mark, end }: LineProps) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  const below = useStacked() && !!mark
  return (
    <View style={[styles.line, below && styles.apart]}>
      {icon && <Icon name={icon} size={20} color={color} />}
      <View testID="words" style={styles.words}>
        <Text
          maxFontSizeMultiplier={IN_BUTTON}
          style={{ color: colors[color] }}
          accessibilityElementsHidden
          importantForAccessibility="no"
        >
          {label}
        </Text>
        {hint && (
          <Text size="small" tone="muted" accessibilityElementsHidden importantForAccessibility="no">
            {hint}
          </Text>
        )}
        {below && <View style={styles.below}>{mark}</View>}
      </View>
      {!below && mark}
      {end}
    </View>
  )
}

type Props = LineProps & {
  /** What a screen reader says, where the label alone says too little. */
  name?: string
  onPress: () => void
  disabled?: boolean
  role?: Role
  /** For a radio, a box or a switch. */
  checked?: boolean
  ref?: Ref<PressableInstance>
}

/** One line of a list that does something: of a menu, a choice, the settings. */
export function Row({ name, onPress, disabled = false, role = 'button', checked, ref, ...line }: Props) {
  const styles = useStyles()
  return (
    <Pressable
      ref={ref}
      {...spoken(role, { disabled, checked })}
      accessibilityLabel={name ?? [line.label, line.hint].filter(Boolean).join('. ')}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && pressedStyle, disabled && styles.off]}
    >
      <Line {...line} />
    </Pressable>
  )
}

/**
 * Lines of a card, right under each other. Each has room of its own above and
 * below its words, for a finger, so the card's own gap would come on top of it:
 * they take that much back from it, and reach over nothing.
 */
export function Rows({ style, ...rest }: ViewProps) {
  const styles = useStyles()
  return <View style={[styles.rows, style]} {...rest} />
}

/** What a line has above and below its words at the least. */
const ROOM = space[2]

const useStyles = themed(() => ({
  rows: { marginVertical: -ROOM },
  row: { borderRadius: radius.sm },
  line: { flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: TOUCH, paddingVertical: ROOM },
  // The mark is nearer to its own words than to those of the next line.
  apart: { paddingVertical: space[4] },
  words: { flex: 1, gap: 2 },
  below: { alignItems: 'flex-start', marginTop: space[1] },
  off: { opacity: 0.5 },
}))
