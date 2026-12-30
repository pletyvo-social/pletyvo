import type { Theme } from '@pletyvo/core/themes'
import { createContext, type ReactNode, useCallback, useContext, useLayoutEffect, useState } from 'react'
import { applyTheme, loadTheme, saveTheme } from './themes'

/**
 * The scheme shown, and kept on this device for its next start. The
 * account's choice, and other tabs' picks, reach it through
 * @pletyvo/core/accountColorScheme, signed in.
 */
type ThemeContextValue = { theme: Theme; setTheme: (theme: Theme) => void }

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState(loadTheme)

  useLayoutEffect(() => applyTheme(theme), [theme])

  const setTheme = useCallback((next: Theme) => {
    saveTheme(next)
    setThemeState(next)
  }, [])

  return <ThemeContext value={{ theme, setTheme }}>{children}</ThemeContext>
}

// eslint-disable-next-line react/only-export-components
export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>')
  return ctx
}
