import { knownSignedOut } from '@pletyvo/api-client/session'
import type { NativeIntent } from 'expo-router'

/**
 * Links from other apps only open this one: whoever sends such a link
 * doesn't choose the page. At a start the app finds its first page itself.
 */
export const redirectSystemPath: NonNullable<NativeIntent['redirectSystemPath']> = ({ initial }) => {
  if (initial) return '/'
  return knownSignedOut() ? null : '/(tabs)/(feed)/feed'
}
