import { BottomSheetModal } from '@expo/ui/community/bottom-sheet'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScrollView, useWindowDimensions, View } from 'react-native'
import { useKeyboardState } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { IconButton } from './Button'
import { Text } from './Text'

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
  children: ReactNode
}

/** The handle above the title, and a strip of the page behind. */
const EDGES = 40

/**
 * The phone's own sheet, in place of the web app's dialogs. It stays where it
 * is written, open or not: taken away while open, it would vanish at once.
 */
export function Sheet({ title, open, onClose, busy = false, tall = false, onClosed, children }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { height } = useWindowDimensions()
  const { top } = useSafeAreaInsets()
  const keyboard = useKeyboardState((state) => state.height)
  const [head, setHead] = useState(0)
  const sheet = useRef<BottomSheetModal>(null)
  /** What is in it stays while it slides away. */
  const [there, setThere] = useState(open)
  if (open && !there) setThere(true)
  /** What is left for it above the keyboard: without a limit the title and the cross would leave the screen. */
  const room = Math.min(height * 0.75, height - top - keyboard - head - EDGES)

  useEffect(() => {
    if (open) sheet.current?.present()
    else sheet.current?.dismiss()
  }, [open])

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
      {there && (
        <View style={tall ? styles.tall : undefined}>
          <View testID="sheet head" style={styles.head} onLayout={({ nativeEvent }) => setHead(nativeEvent.layout.height)}>
            <Text size="title" weight="bold" accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <IconButton icon="close" label={t('photo.close')} disabled={busy} onPress={onClose} />
          </View>
          {tall ? (
            <View style={styles.tall}>{children}</View>
          ) : (
            <ScrollView
              testID="sheet"
              style={{ maxHeight: room }}
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
              alwaysBounceVertical={false}
            >
              {children}
            </ScrollView>
          )}
        </View>
      )}
    </BottomSheetModal>
  )
}

const useStyles = themed((color) => ({
  ground: { backgroundColor: color.surface },
  tall: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space[2], paddingLeft: space[4], paddingRight: space[1] },
  title: { flex: 1 },
  content: { gap: space[3], paddingHorizontal: space[4], paddingTop: space[1], paddingBottom: space[4] },
}))
