import { useNavigation } from 'expo-router'
import { StackActions } from 'expo-router/react-navigation'

/**
 * Takes this page away once what one did on it is done: a form is saved, what
 * it shows is deleted. One may have gone on meanwhile, to another tab or back
 * from here: `router.back()` would then take away the page one is on. This
 * leaves that alone, and does nothing when its own page is gone already.
 */
export function useLeave(): () => void {
  const page = useNavigation()
  return () => {
    // Aimed at this stack, the router takes out the page that asks, and not the one on top.
    const stack = page.getState()
    if (stack) page.dispatch({ ...StackActions.pop(), target: stack.key })
  }
}
