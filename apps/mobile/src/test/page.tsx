import { type MyProfile, MyProfileContext } from '@pletyvo/core/myProfile'
import type { Language } from '@pletyvo/i18n'
import type { ReactElement } from 'react'
import { renderRouter } from 'expo-router/testing-library'
import i18n from '../i18n'
import { Around } from './show'

/** Puts a part on a page of its own: for what asks whether its page is in view. */
export async function showPage(part: ReactElement, language: Language = 'en') {
  await i18n.changeLanguage(language)
  return renderRouter({ index: () => <Around>{part}</Around> })
}

const mine = {
  username: 'olena',
  handle: '@olena@pletyvo.net.ua',
  displayName: 'Olena',
  admin: false,
} as MyProfile

/** Around a part that asks who is signed in: Olena, as on the server of server.ts. */
export const ForOlena = ({ children }: { children: ReactElement }) => (
  <MyProfileContext value={{ profile: mine, save: async () => undefined }}>{children}</MyProfileContext>
)
