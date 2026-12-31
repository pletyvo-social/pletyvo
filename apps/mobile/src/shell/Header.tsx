import { initialOf, nameOf, useMyProfile } from '@pletyvo/core/myProfile'
import { badgeText, useNotifications } from '@pletyvo/core/notifications'
import { avatarColorOf } from '@pletyvo/core/views'
import type { NativeStackNavigationOptions } from 'expo-router'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import { IN_BAR } from '../theme/growth'
import { radius, TOUCH } from '../theme/sizes'
import { themed } from '../theme/themed'
import { Avatar } from '../ui/Avatar'
import { IconButton, pressedStyle } from '../ui/Button'
import { Text } from '../ui/Text'
import { useAccountMenu } from './AccountMenu'
import { open } from './open'

/** A picture or a name at the start of the bar: iOS 26 would put the glass of its buttons behind each. */
const atStart = (...elements: ReactElement[]): NativeStackNavigationOptions => ({
  unstable_headerLeftItems: () => elements.map((element) => ({ type: 'custom', element, hidesSharedBackground: true })),
  headerLeft: () => elements[0],
})

/** The bar of each tab's first page, with the page's title or, in its place, the app's name. */
export const barOfTab = (title: string, name?: ReactElement): NativeStackNavigationOptions => ({
  title,
  headerRight: () => <Tools />,
  ...(name ? barWithName(name, <AccountButton />) : atStart(<AccountButton />)),
})

/**
 * A bar with the app's name in place of a title. An iPhone centres a drawing
 * that stands for a title, or moves it aside for want of room, so that its
 * length would decide where it is: there it comes last of what is at the start.
 */
export const barWithName = (name: ReactElement, before?: ReactElement): NativeStackNavigationOptions =>
  Platform.OS === 'ios'
    ? { headerTitle: '', ...atStart(...(before ? [before, name] : [name])) }
    : { headerTitle: () => name, headerTitleAlign: 'left', ...(before && atStart(before)) }

/** The person's own picture, in the bar of each tab's first page. */
export function AccountButton() {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  const openMenu = useAccountMenu()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('header.account')}
      onPress={openMenu}
      style={({ pressed }) => [fixed.account, pressed && pressedStyle]}
    >
      <Avatar initial={initialOf(nameOf(profile))} color={avatarColorOf(profile.handle)} src={profile.avatarUrl} size={32} />
    </Pressable>
  )
}

/** Search and the notifications, in the same bar. */
export function Tools() {
  const { t } = useTranslation()
  const styles = useStyles()
  const unread = useNotifications().count ?? 0
  return (
    <View style={fixed.tools}>
      <IconButton icon="search" most={IN_BAR} label={t('header.search')} onPress={() => open('/search')} />
      <View>
        <IconButton
          icon="bell"
          most={IN_BAR}
          label={unread > 0 ? t('notifications.bellUnread', { count: unread }) : t('notifications.bell')}
          onPress={() => open('/notifications')}
        />
        {unread > 0 && (
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.badge}>
            <Text weight="strong" tone="surface" allowFontScaling={false} style={styles.count}>
              {badgeText(unread)}
            </Text>
          </View>
        )}
      </View>
    </View>
  )
}

const fixed = StyleSheet.create({
  account: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  tools: { flexDirection: 'row' },
})

const useStyles = themed((color) => ({
  badge: {
    position: 'absolute',
    top: 4,
    left: TOUCH / 2 + 2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: color.link,
  },
  count: { fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] },
}))
