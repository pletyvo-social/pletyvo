import { useMyProfile } from '@pletyvo/core/myProfile'
import { Stack, useIsFocused } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Logo } from '../ui/Logo'
import { InTab } from '../ui/sides'
import { useBar } from './bar'
import { barOfTab } from './Header'

/**
 * The pages of one tab, one on top of the other. The system's bar makes all
 * five at the start: a tab's pages wait until someone looks at it, so that
 * they don't all ask the server at once.
 */
export function TabStack() {
  const { t } = useTranslation()
  const bar = useBar()
  const { profile } = useMyProfile()
  const focused = useIsFocused()
  const [looked, setLooked] = useState(focused)
  if (focused && !looked) setLooked(true)
  if (!looked) return null

  return (
    <InTab value={true}>
      <Stack screenOptions={bar}>
        <Stack.Screen name="feed" options={barOfTab(t('nav.feed'), <Logo page={t('nav.feed')} />)} />
        <Stack.Screen name="friends" options={barOfTab(t('friends.title'))} />
        <Stack.Screen name="groups" options={barOfTab(t('groupList.title'))} />
        <Stack.Screen name="messages/index" options={barOfTab(t('nav.messages'))} />
        <Stack.Screen name="me/index" options={barOfTab(t('nav.myPage'))} />
        <Stack.Screen name="me/edit" options={{ title: t('profileEdit.title') }} />
        <Stack.Screen name="me/stickers/index" options={{ title: t('stickers.mine') }} />
        <Stack.Screen name="me/stickers/new" options={{ title: t('stickers.new') }} />
        <Stack.Screen name="stickers/[id]/edit" options={{ title: t('stickers.edit') }} />
        <Stack.Screen name="u/[username]/stickers" options={{ title: t('stickers.title') }} />
        <Stack.Screen name="g/[slug]/stickers" options={{ title: t('stickers.group') }} />
        <Stack.Screen name="g/[slug]/stickers/new" options={{ title: t('stickers.new') }} />
        {/* Once it is known whose they are, the page says so. */}
        {['me/photos/index', 'me/photos/posts', 'u/[username]/photos/index', 'u/[username]/photos/posts', 'albums/[id]'].map((name) => (
          <Stack.Screen key={name} name={name} options={{ title: t('albums.title') }} />
        ))}
        <Stack.Screen name="p/[id]" options={{ title: t('postPage.title') }} />
        {['u/[username]', 'g/[slug]', 'persona/[name]'].map((name) => (
          <Stack.Screen key={name} name={name} options={{ title: '' }} />
        ))}
        <Stack.Screen name="search" options={{ title: t('search.title') }} />
        <Stack.Screen name="notifications" options={{ title: t('notifications.title') }} />
        <Stack.Screen name="settings" options={{ title: t('settings.title') }} />
        {/* Administrators only. A guide for the app: the server refuses anyone else. */}
        <Stack.Protected guard={profile.admin}>
          <Stack.Screen name="moderation/index" options={{ title: t('moderation.title') }} />
        </Stack.Protected>
      </Stack>
    </InTab>
  )
}
