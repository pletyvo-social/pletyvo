import type { Theme } from '@pletyvo/core/themes'
import { DefaultTheme, Stack, ThemeProvider as RouterTheme, usePathname } from 'expo-router'
import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { StyleSheet } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import '../i18n'
import { ThemeProvider, useTheme } from '../theme/ThemeProvider'
import { Questions } from '../ui/Questions'
import { watchReader } from '../ui/reader'
import { useBar } from './bar'
import { NoAnswer, Starting } from './NoAnswer'
import { SessionProvider, useSession } from './Session'
import { useSplashLimit } from './splash'

/** The whole app: what every page needs around it, and which pages there are for whoever holds the phone. */
export function Root() {
  useEffect(watchReader, [])
  return (
    <GestureHandlerRootView style={styles.root}>
      <KeyboardProvider>
        <ThemeProvider>
          <SessionProvider>
            <Pages />
          </SessionProvider>
          <Questions />
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}

/** The scheme for what the router draws: the grounds of pages, the buttons in its bars. */
const routerTheme = ({ type, colors }: Theme): typeof DefaultTheme => ({
  dark: type === 'dark',
  colors: {
    primary: colors.link,
    background: colors.bg,
    card: colors.header,
    text: colors.text,
    border: colors.border,
    notification: colors.badge,
  },
  fonts: DefaultTheme.fonts,
})

function Pages() {
  const { t } = useTranslation()
  const { theme } = useTheme()
  const { state, retry } = useSession()
  const bar = useBar()
  const path = usePathname()
  const shown = useMemo(() => routerTheme(theme), [theme])
  useSplashLimit()

  if (state.at === 'checking') return <Starting />
  if (state.at === 'failed') return <NoAnswer message={state.message} onRetry={retry} />
  const signedIn = state.at === 'in'
  return (
    <RouterTheme value={shown}>
      <Stack screenOptions={{ ...bar, headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={signedIn} redirectTo="(auth)">
          {/* Under a photo, an iPhone goes by this page for the colour of its clock, not by the photo. */}
          <Stack.Screen name="(tabs)" options={{ statusBarStyle: path === '/photo' ? 'light' : bar.statusBarStyle }} />
          {/* The page under it shows through while it is pulled down. */}
          <Stack.Screen
            name="photo"
            options={{
              presentation: 'transparentModal',
              contentStyle: { backgroundColor: 'transparent' },
              animation: 'fade',
              gestureEnabled: false,
              statusBarStyle: 'light',
            }}
          />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn} redirectTo="(tabs)">
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        <Stack.Screen name="rules" options={{ headerShown: true, title: t('auth.rules.title') }} />
      </Stack>
    </RouterTheme>
  )
}

const styles = StyleSheet.create({ root: { flex: 1 } })
