import { type ReactNode, type Ref, useImperativeHandle, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Pressable,
  type StyleProp,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native'
import { useGrowth } from '../theme/growth'
import { radius, space, textSizes, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { Icon } from './Icon'
import { LiveText, Text } from './Text'
import { useCursorAtStart } from './useCursorAtStart'

type Props = Omit<TextInputProps, 'style'> & {
  label: string
  hint?: string
  error?: string
  /** Looks wrong without a text of its own: one message covers several fields. */
  invalid?: boolean
  /** Fixed text around the value, as `@` or `@server`. The one after it goes below the field when the text is large. */
  lead?: string
  suffix?: string
  /** At the end of the label's row: a counter, a link. */
  aside?: ReactNode
  /** A password: hidden until the person asks to see it. */
  secret?: boolean
  /** How high one of several lines is at first, and how high it grows before its text scrolls: in points for text of the usual size. */
  least?: number
  most?: number
  style?: StyleProp<ViewStyle>
  ref?: Ref<TextInputInstance>
}

/**
 * A field with its label, its hint and what is wrong with it. A screen reader
 * says all three with the field. One of several lines needs its `value`: an
 * iPhone keeps a field that holds its text itself at its first height.
 */
export function TextField({
  label,
  hint,
  error,
  invalid,
  lead,
  suffix,
  aside,
  secret = false,
  multiline,
  least,
  most,
  autoFocus = false,
  style,
  ref,
  onFocus,
  onBlur,
  ...rest
}: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const growth = useGrowth()
  const [focused, setFocused] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const input = useRef<TextInputInstance>(null)
  useImperativeHandle(ref, () => input.current as TextInputInstance)
  useCursorAtStart(input, autoFocus)
  const suffixBelow = useWindowDimensions().fontScale > 1.4

  return (
    <View style={[styles.field, style]}>
      <View style={styles.labels}>
        <Text size="small" weight="strong" style={styles.label} accessibilityElementsHidden importantForAccessibility="no">
          {label}
        </Text>
        {aside}
      </View>
      <View testID="control" style={[styles.control, multiline && styles.tall, focused && styles.focused, (error || invalid) && styles.wrong]}>
        {lead && (
          <Text size="body" tone="muted" style={styles.lead} accessibilityElementsHidden importantForAccessibility="no">
            {lead}
          </Text>
        )}
        <TextInput
          ref={input}
          accessibilityLabel={label}
          accessibilityHint={[error, hint].filter(Boolean).join('. ') || undefined}
          multiline={multiline}
          secureTextEntry={secret && !revealed}
          placeholderTextColor={colors['text-muted']}
          selectionColor={colors.focus}
          cursorColor={colors.focus}
          style={[
            styles.input,
            multiline && styles.lines,
            least !== undefined && { minHeight: least * growth },
            most !== undefined && { maxHeight: most * growth },
          ]}
          onFocus={(event) => {
            setFocused(true)
            onFocus?.(event)
          }}
          onBlur={(event) => {
            setFocused(false)
            onBlur?.(event)
          }}
          {...rest}
        />
        {suffix && !suffixBelow && (
          <Text size="body" tone="muted" numberOfLines={1} style={styles.suffix} accessibilityElementsHidden importantForAccessibility="no">
            {suffix}
          </Text>
        )}
        {secret && (
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={t('auth.showPassword')}
            accessibilityState={{ checked: revealed }}
            style={({ pressed }) => [styles.reveal, pressed && pressedStyle]}
            onPress={() => setRevealed((shown) => !shown)}
          >
            <Icon name={revealed ? 'eyeOff' : 'eye'} size={20} color="text-muted" />
          </Pressable>
        )}
      </View>
      {suffix && suffixBelow && (
        <Text size="body" tone="muted" accessibilityElementsHidden importantForAccessibility="no">
          {suffix}
        </Text>
      )}
      {hint && (
        <Text size="tiny" tone="muted" accessibilityElementsHidden importantForAccessibility="no">
          {hint}
        </Text>
      )}
      {error && (
        <LiveText size="tiny" weight="strong" tone="like">
          {error}
        </LiveText>
      )}
    </View>
  )
}

const useStyles = themed((color) => ({
  field: { gap: 6 },
  // What doesn't fit beside the label goes under it, before a word of the label breaks.
  labels: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[2] },
  label: { marginRight: 'auto' },
  control: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    borderWidth: 1,
    borderColor: color['field-border'],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.bg,
  },
  tall: { alignItems: 'stretch' },
  focused: { borderColor: color.focus, backgroundColor: color.surface },
  wrong: { borderColor: color.like },
  // No line height: iPhones would set the text of an input off its middle.
  input: { flex: 1, minHeight: TOUCH, paddingHorizontal: space[3], paddingVertical: space[2], fontSize: 16, color: color.text },
  lines: { minHeight: 96, textAlignVertical: 'top' },
  lead: { ...textSizes.body, paddingLeft: space[3], marginRight: 2 - space[3] },
  suffix: { flexShrink: 1, maxWidth: '65%', paddingRight: space[3] },
  reveal: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
}))
