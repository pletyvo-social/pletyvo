import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TextInput, type TextInputInstance, type TextInputProps, View } from 'react-native'
import { radius, space, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { IconButton } from './Button'
import { Icon } from './Icon'
import { useLead } from './useLead'

type Props = Omit<TextInputProps, 'style' | 'multiline' | 'value' | 'onChangeText'> & {
  /** What is looked for: it stands in the field until something is written. */
  label: string
  value: string
  onChangeText: (text: string) => void
  ref?: Ref<TextInputInstance>
}

/** Where one writes what to look for, with a cross to start over. */
export function SearchField({ label, value, onChangeText, onFocus, onBlur, ref, ...rest }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const [focused, setFocused] = useState(false)
  const lead = useLead()
  const input = useRef<TextInputInstance>(null)
  useImperativeHandle(ref, () => input.current as TextInputInstance)
  return (
    <View style={[styles.field, focused && styles.focused]}>
      <Icon name="search" size={18} color="text-muted" />
      <TextInput
        ref={input}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.focus}
        cursorColor={colors.focus}
        value={value}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        style={styles.input}
        onChangeText={onChangeText}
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
      {value !== '' && (
        <IconButton
          icon="close"
          size={18}
          color="text-muted"
          label={t('friends.clear')}
          onPress={() => {
            onChangeText('')
            lead(() => input.current)
          }}
        />
      )}
    </View>
  )
}

const useStyles = themed((color) => ({
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: TOUCH,
    paddingLeft: space[3],
    borderWidth: 1,
    borderColor: color['field-border'],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.surface,
  },
  focused: { borderColor: color.focus },
  // No line height: iPhones would set the text of an input off its middle.
  input: { flex: 1, alignSelf: 'stretch', paddingHorizontal: space[2], paddingVertical: space[2], fontSize: 16, color: color.text },
}))
