import { errorText } from '@pletyvo/api-client/api'
import { useAccountColorScheme } from '@pletyvo/core/accountColorScheme'
import { useFriendSummary } from '@pletyvo/core/friends'
import { useLiveNotifications } from '@pletyvo/core/liveNotifications'
import { useUnreadMessages } from '@pletyvo/core/messages/unread'
import { MyProfileContext } from '@pletyvo/core/myProfile'
import { badgeText } from '@pletyvo/core/notifications'
import { useProfileStore } from '@pletyvo/core/profileStore'
import { usePathname, useSegments, useUnstableGlobalHref } from 'expo-router'
import { NativeTabs } from 'expo-router/native-tabs'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Platform, useWindowDimensions } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { AccountMenu } from './AccountMenu'
import { NoAnswer, Starting } from './NoAnswer'
import { open, type Tab, TABS } from './open'
import { useSession } from './Session'
import { useSplashOver } from './splash'

/** The app for whoever is signed in. Its pages all need the person's own profile, so that comes first. */
export function Shell() {
  const { store, loaded, restart } = useProfileStore()
  if (!store) {
    return loaded.status === 'failed' ? <NoAnswer message={errorText(loaded.error)} onRetry={restart} /> : <Starting />
  }
  return (
    <MyProfileContext value={store}>
      <AccountMenu>
        <Tabs />
        <Places />
      </AccountMenu>
    </MyProfileContext>
  )
}

/** Pictures of the icons in packages/core/src/icons.ts: the system's bar takes no drawings (scripts/tab-icons.mjs). */
const icons: Record<Tab, number> = {
  feed: require('../../assets/tabs/feed.png'),
  friends: require('../../assets/tabs/friends.png'),
  groups: require('../../assets/tabs/groups.png'),
  messages: require('../../assets/tabs/messages.png'),
  me: require('../../assets/tabs/me.png'),
}

/**
 * The names under the icons: five of them share the phone's width, so they
 * keep one size, as the bar does, whatever the text size in the phone is. On
 * Android that size is the web app's; an iPhone has its own, which iOS 17
 * needs to be told, or it cuts the longest name short at the largest text.
 * Before iOS 26 all five have equal room, which at 10 points is too little
 * for that name on the narrowest screens.
 */
function useNameStyle() {
  const { width, fontScale } = useWindowDimensions()
  if (Platform.OS === 'ios') {
    const tight = width < 390 && Number.parseInt(Platform.Version, 10) < 26
    return { fontSize: tight ? 9 : 10, fontWeight: '500' } as const
  }
  return { fontSize: (width < 375 ? 10 : 11) / fontScale }
}

/** The system's bar with the five tabs, and what waits in them. */
function Tabs() {
  const { t } = useTranslation()
  const shown = useTheme()
  const { colors } = shown.theme
  const name = useNameStyle()
  // A conversation has the whole screen.
  const inChat = /^\/messages\/[^/]+/.test(usePathname())
  const requests = useFriendSummary()?.incoming ?? 0
  const { messages = 0, requests: asking = 0, invitations = 0 } = useUnreadMessages() ?? {}
  useLiveNotifications()
  useAccountColorScheme(shown)
  useSplashOver()

  /** How many wait in a tab, and for a screen reader of what. */
  const waiting: Partial<Record<Tab, { count: number; words: (string | false)[] }>> = {
    friends: { count: requests, words: [requests > 0 && t('nav.friendRequests', { count: requests })] },
    messages: {
      count: messages + asking + invitations,
      words: [
        messages > 0 && t('nav.unread', { count: messages }),
        asking > 0 && t('messages.list.waiting', { count: asking }),
        invitations > 0 && t('groupChats.invitation.waiting', { count: invitations }),
      ],
    },
  }

  return (
    <NativeTabs
      hidden={inChat}
      // With five tabs Android would name only the one that is open.
      labelVisibilityMode="labeled"
      tintColor={colors.link}
      iconColor={{ default: colors['text-muted'], selected: colors.link }}
      labelStyle={{
        default: { ...name, color: colors['text-muted'] },
        selected: { ...name, color: colors.link },
      }}
      backgroundColor={colors.surface}
      // Before iOS 26 the bar is see-through where the system takes the page to end above it, and it gets that wrong once the app has scrolled.
      disableTransparentOnScrollEdge
      badgeBackgroundColor={colors.link}
      badgeTextColor={colors.surface}
      indicatorColor={colors.active}
      rippleColor={colors.active}
    >
      {TABS.map((tab) => {
        const { count, words } = waiting[tab] ?? { count: 0, words: [] }
        return (
          <NativeTabs.Trigger
            key={tab}
            name={`(${tab})`}
            accessibilityLabel={[t(`nav.${tab}`), ...words].filter(Boolean).join(', ')}
            // An iPhone's pages make room for the bar themselves (`PageScroll`).
            disableAutomaticContentInsets={Platform.OS === 'ios'}
          >
            <NativeTabs.Trigger.Icon src={icons[tab]} renderingMode="template" />
            <NativeTabs.Trigger.Label>{t(`nav.${tab}`)}</NativeTabs.Trigger.Label>
            {count > 0 && <NativeTabs.Trigger.Badge>{badgeText(count)}</NativeTabs.Trigger.Badge>}
          </NativeTabs.Trigger>
        )
      })}
    </NativeTabs>
  )
}

/** Leads back to where the person was when their sign-in ended by itself, and notes where they are from then on. */
function Places() {
  const { state, seen } = useSession()
  const path = useUnstableGlobalHref()
  const segments: string[] = useSegments()
  const tab = TABS.find((name) => segments.includes(`(${name})`)) ?? 'feed'
  const back = useRef(state.at === 'in' ? state.back : undefined)

  useEffect(() => {
    const place = back.current
    back.current = undefined
    if (place) open(place.path, place.tab)
    else seen({ path, tab })
  }, [path, tab, seen])
  return null
}
