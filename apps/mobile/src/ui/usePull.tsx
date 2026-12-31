import { errorText } from '@pletyvo/api-client/api'
import { useIsFocused } from 'expo-router'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { RefreshControl } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { Notice } from './Notice'

/** Whether something is over the page in view that one looks at for a moment: a photo. The page isn't left then. */
let covered = false
export const coverPage = (over: boolean) => {
  covered = over
}

/**
 * A page that is read again by `refresh`, which rejects when that fails: the
 * circle for its list, which turns while it is pulled down, and the notice to
 * put above all of it, which says why it couldn't be read.
 *
 * A page stays where it is while others are over it or another tab is in view;
 * the web's opens anew each time. So it is read again when one comes back to
 * it, too, but quietly: nobody asked, so nothing is said when that fails.
 */
export function usePull(refresh?: () => Promise<unknown>) {
  const { colors } = useTheme().theme
  const [turning, setTurning] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const inView = useIsFocused()
  const left = useRef(false)
  const again = useEffectEvent(async () => {
    try {
      await refresh?.()
      setFailure(null)
    } catch {
      // What the page shows stays.
    }
  })

  useEffect(() => {
    if (!inView) left.current = !covered
    else if (left.current) {
      left.current = false
      void again()
    }
  }, [inView])

  async function pulled() {
    setTurning(true)
    // Were it to fail with the same words once more, a screen reader would say nothing of words that stayed.
    setFailure(null)
    try {
      await refresh?.()
    } catch (error) {
      setFailure(errorText(error))
    }
    setTurning(false)
  }

  return {
    notice: failure && <Notice error>{failure}</Notice>,
    circle: refresh && (
      <RefreshControl
        refreshing={turning}
        onRefresh={() => void pulled()}
        tintColor={colors.link}
        colors={[colors.link]}
        progressBackgroundColor={colors.surface}
      />
    ),
  }
}
