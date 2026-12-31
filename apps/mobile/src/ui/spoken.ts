import { type AccessibilityProps, type AccessibilityState, Platform } from 'react-native'
import i18n from '../i18n'

export type Role = 'button' | 'link' | 'radio' | 'checkbox' | 'switch'

type Spoken = Pick<AccessibilityProps, 'accessibilityRole' | 'accessibilityState' | 'accessibilityValue'>

/**
 * What a part is and how it stands, for a screen reader. iPhones have no
 * radio buttons and boxes to tell of, so React Native adds those words, and
 * "checked", "busy" and "expanded", always in English. There a choice is a
 * button that is selected, and a box is a switch: iOS says both in the phone's
 * language. Whether more is shown, it says in our words.
 */
export function spoken(role: Role, { checked, busy, expanded, ...state }: AccessibilityState): Spoken {
  if (Platform.OS !== 'ios') return { accessibilityRole: role, accessibilityState: { ...state, checked, busy, expanded } }
  const more = expanded !== undefined && { accessibilityValue: { text: i18n.t(expanded ? 'phone.expanded' : 'phone.collapsed') } }
  if (role === 'radio') return { accessibilityRole: 'button', accessibilityState: { ...state, selected: checked === true }, ...more }
  return { accessibilityRole: role === 'checkbox' ? 'switch' : role, accessibilityState: { ...state, checked }, ...more }
}
