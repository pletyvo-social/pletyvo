import { BottomSheetModal } from '@expo/ui/community/bottom-sheet'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native'
import { useKeyboardState } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { IconButton } from './Button'
import { pageCovered } from './reader'
import { COLUMN } from './sides'
import { InSheet, Text } from './Text'

type Props = {
  title: string
  open: boolean
  /** The person closes it: with the cross, a swipe, a tap beside it or Android's back button. */
  onClose: () => void
  /** What was asked in it is under way: it stays. */
  busy?: boolean
  /** As tall as the screen, for a list of its own; otherwise as tall as what is in it. */
  tall?: boolean
  /** It has left the screen. Only then can another sheet or a question open. */
  onClosed?: () => void
  /** The main thing to do in it: it stays in view, under what scrolls. With hardly any room left it scrolls along. */
  foot?: ReactNode
  children: ReactNode
}

/** The handle above the title, and a strip of the page behind. */
const EDGES = 40
/** What one writes in needs this much above the main thing to do. */
const LEAST = 100

/**
 * The phone's own sheet, in place of the web app's dialogs. It stays where it
 * is written, open or not: taken away while open, it would vanish at once.
 * A closed one is nothing at all, so each post of a list may have its own.
 */
export function Sheet({ title, open, onClose, busy = false, tall = false, onClosed, foot, children }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { width, height } = useWindowDimensions()
  const { top, bottom } = useSafeAreaInsets()
  const keyboard = useKeyboardState((state) => state.height)
  const [head, setHead] = useState(0)
  const [under, setUnder] = useState(0)
  const sheet = useRef<BottomSheetModal>(null)
  /** From its first opening until it has slid away. */
  const [there, setThere] = useState(open)
  if (open && !there) setThere(true)
  /** What is left under the title, above the keyboard: without a limit the title and the cross would leave the screen. */
  const left = height - top - keyboard - head - EDGES
  const apart = !!foot && (tall || left - under >= LEAST)
  const room = Math.min(height * 0.75, apart ? left - under : left)
  /** On its side an iPhone gives each sheet the whole screen, and would show what is in it in the middle. */
  const whole = Platform.OS === 'ios' && width > height && { minHeight: height - top - Math.max(bottom, keyboard) - EDGES }

  useEffect(() => {
    if (open) sheet.current?.present()
    else sheet.current?.dismiss()
  }, [open])

  useEffect(() => {
    if (!there) return
    pageCovered(true)
    return () => pageCovered(false)
  }, [there])

  if (!there) return null
  const content = <InSheet value={true}>{children}</InSheet>
  return (
    <BottomSheetModal
      ref={sheet}
      snapPoints={tall ? ['100%'] : undefined}
      enablePanDownToClose={!busy}
      backgroundStyle={styles.ground}
      onDismiss={() => {
        setThere(false)
        if (open) onClose()
        onClosed?.()
      }}
    >
      <View style={[styles.column, tall ? styles.tall : whole]}>
        <View testID="sheet head" style={styles.head} onLayout={({ nativeEvent }) => setHead(nativeEvent.layout.height)}>
          <Text size="title" weight="bold" accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <IconButton icon="close" label={t('photo.close')} disabled={busy} onPress={onClose} />
        </View>
        {tall ? (
          <View style={styles.tall}>{content}</View>
        ) : (
          <ScrollView
            testID="sheet"
            style={{ maxHeight: room }}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            alwaysBounceVertical={false}
          >
            {content}
            {foot && !apart && <View style={styles.together}>{foot}</View>}
          </ScrollView>
        )}
        {apart && (
          <View testID="sheet foot" style={styles.foot} onLayout={({ nativeEvent }) => setUnder(nativeEvent.layout.height)}>
            {foot}
          </View>
        )}
      </View>
    </BottomSheetModal>
  )
}

const useStyles = themed((color) => ({
  ground: { backgroundColor: color.surface },
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  tall: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space[2], paddingLeft: space[4], paddingRight: space[1] },
  title: { flex: 1 },
  content: { gap: space[3], paddingHorizontal: space[4], paddingTop: space[1], paddingBottom: space[4] },
  together: { gap: space[2] },
  foot: { gap: space[2], paddingHorizontal: space[4], paddingTop: space[3], paddingBottom: space[4], borderTopWidth: 1, borderColor: color.border },
}))
