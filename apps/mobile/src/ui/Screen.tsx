import { type ReactNode, useState } from 'react'
import { RefreshControl, type StyleProp, type ViewStyle } from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller'
import { space } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'

type Props = {
  children: ReactNode
  /** Reads the page's data again, when it is pulled down. */
  refresh?: () => Promise<unknown>
  style?: StyleProp<ViewStyle>
}

/** A page that scrolls: between the system's bars, with the field one writes in above the keyboard. Long lists have one of their own. */
export function Screen({ children, refresh, style }: Props) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  const [refreshing, setRefreshing] = useState(false)

  async function pulled() {
    setRefreshing(true)
    // What went wrong is said in the page, as when it is read the first time.
    await refresh?.().catch(() => undefined)
    setRefreshing(false)
  }

  return (
    <KeyboardAwareScrollView
      style={styles.page}
      contentContainerStyle={[styles.content, style]}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      bottomOffset={space[6]}
      refreshControl={
        refresh && (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void pulled()}
            tintColor={colors.link}
            colors={[colors.link]}
            progressBackgroundColor={colors.surface}
          />
        )
      }
    >
      {children}
    </KeyboardAwareScrollView>
  )
}

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  content: { gap: 10, paddingTop: space[3], paddingBottom: space[6] },
}))
