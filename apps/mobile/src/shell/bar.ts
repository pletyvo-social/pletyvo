import type { NativeStackNavigationOptions } from 'expo-router'
import { useMemo } from 'react'
import { clockStyle } from '../theme/clock'
import { useTheme } from '../theme/ThemeProvider'

/** The system's bar above a page, in the scheme's colours. */
export function useBar(): NativeStackNavigationOptions {
  const { theme } = useTheme()
  return useMemo(() => {
    const { colors } = theme
    return {
      statusBarStyle: clockStyle(theme),
      headerStyle: { backgroundColor: colors.header },
      headerTintColor: colors.text,
      headerTitleStyle: { color: colors.text },
      headerShadowVisible: false,
      headerBackButtonDisplayMode: 'minimal',
      contentStyle: { backgroundColor: colors.bg },
    }
  }, [theme])
}
