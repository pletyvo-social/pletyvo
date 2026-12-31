import type { ShownTheme } from '@pletyvo/core/accountColorScheme'
import { defaultTheme, type Theme, themeById } from '@pletyvo/core/themes'
import { StatusBar } from 'expo-status-bar'
import { setBackgroundColorAsync } from 'expo-system-ui'
import { createContext, type ReactNode, use, useCallback, useLayoutEffect, useState } from 'react'
import { Appearance } from 'react-native'
import { settings } from '../device/settings'
import { clockStyle } from './clock'

const ThemeContext = createContext<ShownTheme | null>(null)

/** The scheme this phone showed last, to start in it. The account's own comes from the server (accountColorScheme.ts). */
const SCHEME = 'colorScheme'

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setShown] = useState(() => themeById(settings.get(SCHEME)) ?? defaultTheme)

  const setTheme = useCallback((next: Theme) => {
    settings.set(SCHEME, next.id)
    setShown(next)
  }, [])

  // What the phone draws itself: the keyboard, questions, sheets, the calendar, and the ground behind the app.
  useLayoutEffect(() => {
    Appearance.setColorScheme(theme.type === 'universal' ? 'auto' : theme.type)
    setBackgroundColorAsync(theme.colors.bg).catch(() => undefined)
  }, [theme])

  return (
    <ThemeContext value={{ theme, setTheme }}>
      <StatusBar style={clockStyle(theme)} />
      {children}
    </ThemeContext>
  )
}

export function useTheme(): ShownTheme {
  const shown = use(ThemeContext)
  if (!shown) throw new Error('useTheme must be used inside <ThemeProvider>')
  return shown
}
