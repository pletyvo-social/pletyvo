import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { TextInput, type TextInputInstance, type TextInputProps } from 'react-native'
import { useGrowth } from '../theme/growth'
import { radius, space, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { useCursorAtStart } from './useCursorAtStart'
import { useLead } from './useLead'

/** What is selected, or where the cursor is: the two are the same then. */
type Selection = { start: number; end: number }

/** `text` with `piece` in place of what is selected, and where the cursor is after that. */
export function insertAt(text: string, { start, end }: Selection, piece: string): { text: string; caret: number } {
  const from = Math.min(start, text.length)
  return { text: text.slice(0, from) + piece + text.slice(Math.max(end, from)), caret: from + piece.length }
}

export type Writing = {
  focus: () => void
  blur: () => void
  /** Writes at the cursor, whether the keyboard is open or not. */
  insert: (piece: string) => void
  /** A screen reader goes on from here, as `leadReader()` has it; the keyboard stays as it is. */
  leadReader: (said?: string) => void
}

type Props = Omit<TextInputProps, 'style' | 'multiline' | 'selection' | 'value' | 'onChangeText'> & {
  /** What it is for, for a screen reader: the others see its placeholder. */
  label: string
  value: string
  onChangeText: (text: string) => void
  /** More than fits, say. */
  invalid?: boolean
  /** What is in it is being sent. The keyboard stays, and changes nothing. */
  locked?: boolean
  /** How high it grows, in points for text of the usual size: then its text scrolls. */
  most?: number
  ref?: Ref<Writing>
}

/** Where one writes a post, a comment or a message: it grows with the words. */
export function WriteField({
  label,
  value,
  onChangeText,
  invalid = false,
  locked = false,
  most,
  autoFocus = false,
  ref,
  onFocus,
  onBlur,
  onSelectionChange,
  ...rest
}: Props) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  const growth = useGrowth()
  const lead = useLead()
  const input = useRef<TextInputInstance>(null)
  useCursorAtStart(input, autoFocus)
  const [focused, setFocused] = useState(false)
  const selected = useRef<Selection>({ start: value.length, end: value.length })
  /** Where the app itself has put the cursor, until the person moves it. */
  const [placed, setPlaced] = useState<Selection>()

  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    blur: () => input.current?.blur(),
    insert(piece) {
      if (locked) return
      const { text, caret } = insertAt(value, selected.current, piece)
      selected.current = { start: caret, end: caret }
      setPlaced(selected.current)
      onChangeText(text)
    },
    leadReader: (said) => lead(() => input.current, said),
  }))

  return (
    <TextInput
      ref={input}
      accessibilityLabel={label}
      multiline
      value={value}
      selection={placed}
      placeholderTextColor={colors['text-muted']}
      selectionColor={colors.focus}
      cursorColor={colors.focus}
      style={[styles.field, most !== undefined && { maxHeight: most * growth }, focused && styles.focused, invalid && styles.invalid, locked && styles.locked]}
      onChangeText={(text) => {
        if (locked) return
        setPlaced(undefined)
        onChangeText(text)
      }}
      onSelectionChange={(event) => {
        selected.current = event.nativeEvent.selection
        setPlaced(undefined)
        onSelectionChange?.(event)
      }}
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
  )
}

const useStyles = themed((color) => ({
  // No line height: iPhones would set the text of an input off its middle.
  field: {
    minHeight: TOUCH,
    paddingHorizontal: space[3],
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: color['field-border'],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.surface,
    fontSize: 16,
    color: color.text,
    textAlignVertical: 'top',
  },
  focused: { borderColor: color.focus },
  invalid: { borderColor: color.like },
  locked: { color: color['text-muted'] },
}))
