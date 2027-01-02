import { settleWithin } from '@pletyvo/core/settleWithin'
import { Stack } from 'expo-router'
import { createContext, type ReactNode, use, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, type TextInputInstance, View } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { IN_BAR } from '../theme/growth'
import { space, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { pressedStyle } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { onceDrawn } from '../ui/onceDrawn'
import { useReveal } from '../ui/PageScroll'
import { Screen } from '../ui/Screen'
import { useSides } from '../ui/sides'
import { spoken } from '../ui/spoken'
import { Text } from '../ui/Text'
import { useLeave } from './useLeave'
import { useUnsaved } from './useUnsaved'

/** How long a keyboard takes to close at the most, in ms: were one not to say that it has, nothing could be saved. */
const CLOSES = 1000

type Props = {
  children: ReactNode
  /** What the button in the bar says. */
  submit: string
  /** Whether there is something to save: it would be lost with the page. */
  changed: boolean
  /** It can't be saved yet: a picture is still being read. */
  waiting?: boolean
  /** Why it couldn't be saved. */
  failure?: string
  /** Saves it: true once it is. */
  onSubmit: () => Promise<boolean>
  /** The first field that is wrong, once it couldn't be saved for that. It gets the cursor. */
  firstWrong?: () => TextInputInstance | null | undefined
}

const End = createContext<() => void>(() => undefined)
/** Leaves the form that a part is in without a question, once what it is about has gone: it was deleted there. */
export const useEndForm = () => use(End)

/**
 * A page with a form. The button that saves it is in the page's bar, and what
 * went wrong with that right under it: both are in view wherever one is in the
 * form, also with the keyboard open. One doesn't leave with changes unasked.
 */
export function FormPage({ children, submit, changed, waiting = false, failure, onSubmit, firstWrong }: Props) {
  const styles = useStyles()
  const sides = useSides()
  const letGo = useUnsaved(changed)
  const leave = useLeave()
  const [sending, setSending] = useState(false)
  /** How often it couldn't be saved. */
  const [refused, setRefused] = useState(0)

  async function send() {
    setSending(true)
    // Fields change as they say what is wrong with them. What keeps the one with the cursor above the keyboard would lose its place on the page then.
    await settleWithin(KeyboardController.dismiss(), CLOSES)
    if (!(await onSubmit())) {
      setSending(false)
      setRefused((times) => times + 1)
      return
    }
    end()
  }
  function end() {
    letGo()
    leave()
  }
  // The bar is drawn apart from the page, and not each time that something is written on it.
  const latest = useRef(send)
  useLayoutEffect(() => {
    latest.current = send
  })
  const off = !changed || waiting
  const options = useMemo(
    () => ({ headerRight: () => <BarButton words={submit} busy={sending} disabled={off} onPress={() => void latest.current()} /> }),
    [submit, sending, off],
  )

  return (
    <View style={styles.page}>
      <Stack.Screen options={options} />
      {failure && (
        <View style={[styles.failure, sides]}>
          <View style={styles.words}>
            <Notice error>{failure}</Notice>
          </View>
        </View>
      )}
      <Screen>
        <End value={end}>{children}</End>
        {firstWrong && <ToWrong refused={refused} firstWrong={firstWrong} />}
      </Screen>
    </View>
  )
}

/** Brings the field that has to be put right into view and puts the cursor into it, each time that the form is refused. */
function ToWrong({ refused, firstWrong }: { refused: number; firstWrong: NonNullable<Props['firstWrong']> }) {
  const reveal = useReveal()
  const go = useEffectEvent(() => {
    const field = firstWrong()
    if (!field) return
    reveal(field, 'middle', false)
    onceDrawn(() => field.focus())
  })
  useEffect(() => {
    if (refused > 0) go()
  }, [refused])
  return null
}

type BarButtonProps = { words: string; busy: boolean; disabled: boolean; onPress: () => void }

function BarButton({ words, busy, disabled, onPress }: BarButtonProps) {
  const { colors } = useTheme().theme
  const off = disabled || busy
  return (
    <Pressable
      {...spoken('button', { disabled: off, busy })}
      accessibilityLabel={words}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [fixed.button, pressed && pressedStyle, disabled && fixed.off]}
    >
      <Text size="title" weight="strong" maxFontSizeMultiplier={IN_BAR} style={busy && fixed.gone}>
        {words}
      </Text>
      {busy && <ActivityIndicator size="small" color={colors.text} style={StyleSheet.absoluteFill} />}
    </Pressable>
  )
}

const fixed = StyleSheet.create({
  button: { minWidth: TOUCH, minHeight: TOUCH, paddingHorizontal: space[2], alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.45 },
  /** The word keeps its place, or the bar would change its buttons' size. */
  gone: { opacity: 0 },
})

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  failure: { backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  words: { paddingVertical: space[2], paddingHorizontal: space[4] },
}))
