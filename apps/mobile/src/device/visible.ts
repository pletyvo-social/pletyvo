import type { Platform } from '@pletyvo/api-client/platform'
import { AppState } from 'react-native'

/** `inactive` is in view: a sheet of the system's, a call or the app switcher is over the app for a moment. */
const inView = () => AppState.currentState !== 'background'

export const visible: Platform['visible'] = {
  now: inView,
  onChange: (changed) => {
    let before = inView()
    const listening = AppState.addEventListener('change', () => {
      if (inView() === before) return
      before = !before
      changed()
    })
    return () => listening.remove()
  },
}
