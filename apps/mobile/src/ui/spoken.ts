import { type AccessibilityProps, type AccessibilityState, Platform } from 'react-native'

export type Role = 'button' | 'link' | 'radio' | 'checkbox' | 'switch'

/**
 * What a part is and how it stands, for a screen reader. iPhones have no
 * radio buttons and boxes to tell of, so React Native adds those words, and
 * "checked" and "busy", always in English. There a choice is a button that is
 * selected, and a box is a switch: iOS says both in the phone's language.
 */
export function spoken(
  role: Role,
  { checked, busy, ...state }: AccessibilityState,
): Pick<AccessibilityProps, 'accessibilityRole' | 'accessibilityState'> {
  if (Platform.OS !== 'ios') return { accessibilityRole: role, accessibilityState: { ...state, checked, busy } }
  if (role === 'radio') return { accessibilityRole: 'button', accessibilityState: { ...state, selected: checked === true } }
  return { accessibilityRole: role === 'checkbox' ? 'switch' : role, accessibilityState: { ...state, checked } }
}
