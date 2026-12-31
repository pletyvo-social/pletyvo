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
import { IN_BUTTON } from '../theme/growth'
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

type ButtonProps = Common & {
  children: string
  variant?: keyof typeof looks
  size?: 'sm' | 'md'
  icon?: IconName
  /** What it asked for is under way. */
  busy?: boolean
}

export function Button({ children, variant = 'primary', size = 'md', icon, busy = false, disabled = false, style, ...rest }: ButtonProps) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  const { text, ink } = looks[variant]
  const off = disabled || busy
  return (
    <Pressable
      {...spoken('button', { disabled: off, busy })}
      accessibilityLabel={children}
      disabled={off}
      style={({ pressed }) => [styles.button, styles[size], styles[variant], pressed && pressedStyle, disabled && styles.off, style]}
      {...rest}
    >
      {busy ? <ActivityIndicator size="small" color={colors[ink]} /> : icon && <Icon name={icon} size={18} color={ink} />}
      <Text
        size={size === 'sm' ? 'small' : 'body'}
        weight={variant === 'secondary' ? 'medium' : 'strong'}
        tone={text}
        maxFontSizeMultiplier={IN_BUTTON}
        style={styles.label}
      >
        {children}
      </Text>
    </Pressable>
  )
}

type IconButtonProps = Common & {
  icon: IconName
  /** What it does, for a screen reader. */
  label: string
  size?: number
  color?: ThemeToken
  filled?: boolean
  most?: number
}

/** An icon that is a button by itself, with room for a finger around it. */
export function IconButton({ icon, label, size = 22, color = 'text', filled, most, disabled = false, style, ...rest }: IconButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={({ pressed }) => [iconButton, pressed && pressedStyle, disabled && iconOff, style]}
      {...rest}
    >
      <Icon name={icon} size={size} color={color} filled={filled} most={most} />
    </Pressable>
  )
}

/** What is under the finger dims, as in the phone's own apps. */
export const pressedStyle: ViewStyle = { opacity: 0.6 }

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
  sm: { paddingHorizontal: 14 },
  md: { paddingHorizontal: space[4] },
  primary: { backgroundColor: color.primary, borderColor: color.primary },
  secondary: { backgroundColor: color.surface, borderColor: color.border },
  danger: { backgroundColor: color.like, borderColor: color.like },
  quiet: { backgroundColor: 'transparent', borderColor: 'transparent' },
  off: { opacity: 0.6 },
  label: { flexShrink: 1, textAlign: 'center' },
}))
