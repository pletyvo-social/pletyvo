import type { ReactNode } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { PageScroll } from './PageScroll'
import { useSides } from './sides'
import { usePull } from './usePull'

type Props = {
  children: ReactNode
  /**
   * Reads the page's data again, while what it shows stays: when it is pulled
   * down, and when one comes back to it. `refreshOrThrow()` of what the page
   * reads: once it rejects, the page says why.
   */
  refresh?: () => Promise<unknown>
  style?: StyleProp<ViewStyle>
}

/** A page that scrolls: between the system's bars, with the field one writes in above the keyboard. Long lists have one of their own. */
export function Screen({ children, refresh, style }: Props) {
  const styles = useStyles()
  const sides = useSides()
  const { circle, notice } = usePull(refresh)
  return (
    <PageScroll
      style={styles.page}
      contentContainerStyle={[styles.content, sides, style]}
      keyboardShouldPersistTaps="handled"
      refreshControl={circle}
    >
      {notice && <View style={styles.notice}>{notice}</View>}
      {children}
    </PageScroll>
  )
}

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  content: { gap: 10, paddingTop: space[3], paddingBottom: space[6] },
  notice: { paddingHorizontal: space[4] },
}))
