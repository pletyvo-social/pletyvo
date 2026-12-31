import type { ThemeToken } from '@pletyvo/core/themes'
import type { Ref } from 'react'
import {
  ActivityIndicator,
  Pressable,
  type PressableInstance,
  type PressableProps,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from 'react-native'
import { IN_BUTTON, useBeside, useLow } from '../theme/growth'
import { radius, space, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { Icon, type IconName } from './Icon'
import { spoken } from './spoken'
import { Text } from './Text'

type Common = Omit<PressableProps, 'children' | 'style' | 'disabled'> & {
  disabled?: boolean
  style?: StyleProp<ViewStyle>
  ref?: Ref<PressableInstance>
}

const looks = {
  /** The main thing to do. */
  primary: { text: 'onPrimary', ink: 'on-primary' },
  secondary: { text: 'text', ink: 'text' },
  /** What can't be undone. */
  danger: { text: 'surface', ink: 'surface' },
  /** Beside something that matters more: only its words, as a link. */
  quiet: { text: 'link', ink: 'link' },
} as const satisfies Record<string, { text: string; ink: ThemeToken }>

/** The room beside the words, inside the border. */
const SIDES = { sm: 14, md: space[4] }

type ButtonProps = Common & {
  children: string
  variant?: keyof typeof looks
  size?: keyof typeof SIDES
  icon?: IconName
  /** What it asked for is under way. */
  busy?: boolean
  /** For a quiet one under or after a text: its words stand where a line of that text would. */
  flush?: boolean
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  icon,
  busy = false,
  flush = false,
  disabled = false,
  style,
  ...rest
}: ButtonProps) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  const { minHeight, hitSlop } = useLow()
  const { text, ink } = looks[variant]
  const off = disabled || busy
  return (
    <Pressable
      {...spoken('button', { disabled: off, busy })}
      accessibilityLabel={children}
      disabled={off}
      hitSlop={flush ? { ...hitSlop, left: space[2], right: space[2] } : undefined}
      style={({ pressed }) => [
        styles.button,
        styles[size],
        styles[variant],
        flush && [styles.flush, { minHeight }],
        pressed && pressedStyle,
        disabled && styles.off,
        style,
      ]}
      {...rest}
    >
      {busy ? <ActivityIndicator size="small" color={colors[ink]} /> : icon && <Icon name={icon} size={18} color={ink} />}
      <Text
        size={size === 'sm' ? 'small' : 'body'}
        weight={variant === 'secondary' ? 'medium' : 'strong'}
        tone={text}
        maxFontSizeMultiplier={IN_BUTTON}
        style={[styles.label, flush && styles.line]}
      >
        {children}
      </Text>
    </Pressable>
  )
}

export type Edge = 'start' | 'end'

type IconButtonProps = Common & {
  icon: IconName
  /** What it does, for a screen reader. */
  label: string
  size?: number
  color?: ThemeToken
  filled?: boolean
  most?: number
  /** In a line of small ones: as low as that line, and only as wide as it needs to stand apart from them. */
  narrow?: boolean
  /** It stands at this edge: the icon is in line with what is above and below it. */
  edge?: Edge
}

/** An icon that is a button by itself, with room for a finger around it. */
export function IconButton({
  icon,
  label,
  size = 22,
  color = 'text',
  filled,
  most,
  narrow = false,
  edge,
  disabled = false,
  style,
  ...rest
}: IconButtonProps) {
  const low = useLow()
  const beside = useBeside(size)
  const atEdge = edge && ({ minWidth: TOUCH - beside, alignItems: `flex-${edge}` } as const)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={narrow ? low.hitSlop : edge && { [edge === 'start' ? 'left' : 'right']: beside }}
      style={({ pressed }) => [
        iconButton,
        narrow && { minWidth: 0, minHeight: low.minHeight, paddingHorizontal: IN_LINE },
        atEdge,
        pressed && pressedStyle,
        disabled && iconOff,
        style,
      ]}
      {...rest}
    >
      <Icon name={icon} size={size} color={color} filled={filled} most={most} />
    </Pressable>
  )
}

/** What is under the finger dims, as in the phone's own apps. */
export const pressedStyle: ViewStyle = { opacity: 0.6 }

/** What a button in a line of small ones has on each side: half of the room to the next one. */
export const IN_LINE = 9

const { iconButton, iconOff } = StyleSheet.create({
  iconButton: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  iconOff: { opacity: 0.4 },
})

const useStyles = themed((color) => ({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[2],
    minHeight: TOUCH,
    paddingVertical: space[2],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    borderWidth: 1,
  },
  sm: { paddingHorizontal: SIDES.sm },
  md: { paddingHorizontal: SIDES.md },
  primary: { backgroundColor: color.primary, borderColor: color.primary },
  secondary: { backgroundColor: color.surface, borderColor: color.border },
  danger: { backgroundColor: color.like, borderColor: color.like },
  quiet: { backgroundColor: 'transparent', borderColor: 'transparent' },
  flush: { alignSelf: 'flex-start', paddingHorizontal: 0, paddingVertical: 0, borderWidth: 0 },
  off: { opacity: 0.6 },
  label: { flexShrink: 1, textAlign: 'center' },
  line: { textAlign: 'left' },
}))
