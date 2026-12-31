import { errorText, signOut } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { settleWithin } from '@pletyvo/core/settleWithin'
import { somethingUnsaved } from '@pletyvo/core/unsaved'
import { createContext, type ReactNode, use, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, View } from 'react-native'
import { disablePush } from '../device/push'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { ask } from '../ui/ask'
import { Menu, type MenuEntry } from '../ui/Menu'
import { open } from './open'

/** How long signing out waits for this phone's notifications to be turned off. */
const PUSH_MS = 3000

const OpenMenu = createContext<() => void>(() => undefined)

/** Opens the menu behind the person's own picture. */
export const useAccountMenu = () => use(OpenMenu)

/** The person's own page, the settings and the way out, over any page of `children`. */
export function AccountMenu({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const { profile } = useMyProfile()
  const [shown, setShown] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const show = useCallback(() => setShown(true), [])

  async function askToLeave() {
    const question = { title: t('phone.unsent.title'), body: t('phone.unsent.body'), confirm: t('header.signOut') }
    if (!somethingUnsaved() || (await ask(question))) void leave()
  }

  async function leave() {
    setLeaving(true)
    try {
      // First, while there is still a sign-in to do it with. One that takes long doesn't keep the person here.
      await settleWithin(disablePush(), PUSH_MS)
      await signOut()
    } catch (error) {
      setLeaving(false)
      const again = await ask({ title: t('header.signOutFailed'), body: errorText(error), confirm: t('app.retry'), plain: true })
      if (again) void leave()
    }
  }

  const items: MenuEntry[] = [
    { id: 'me', label: t('nav.myPage'), icon: 'me', onSelect: () => open('/me') },
    { id: 'settings', label: t('nav.settings'), icon: 'settings', onSelect: () => open('/settings') },
    { id: 'line', separator: true },
    { id: 'signOut', label: t('header.signOut'), icon: 'signOut', onSelect: () => void askToLeave() },
  ]
  if (profile.admin) {
    items.splice(
      2,
      0,
      { id: 'moderationAbove', separator: true },
      { id: 'moderation', label: t('nav.moderation'), icon: 'shield', onSelect: () => open('/moderation') },
    )
  }

  return (
    <OpenMenu value={show}>
      {children}
      <Menu label={t('header.account')} items={items} open={shown} onOpenChange={setShown} />
      {leaving && (
        <View accessibilityViewIsModal accessibilityLabel={t('app.loading')} accessible style={styles.leaving}>
          <ActivityIndicator size="large" color={colors.text} />
        </View>
      )}
    </OpenMenu>
  )
}

const useStyles = themed((color) => ({
  leaving: {
    position: 'absolute',
    inset: 0,
    alignItems: 'center',
    justifyContent: 'center',
    // The page behind stays in sight: it comes back should the server not answer.
    backgroundColor: `${color.bg}CC`,
  },
}))
