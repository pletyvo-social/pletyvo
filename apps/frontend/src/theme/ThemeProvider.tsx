import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from 'react'
import { applyTheme, loadTheme, saveTheme, type Theme } from './themes'

type ThemeContextValue = { theme: Theme; setTheme: (theme: Theme) => void }

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState(loadTheme)

  useLayoutEffect(() => applyTheme(theme), [theme])

  function setTheme(next: Theme) {
    saveTheme(next)
    setThemeState(next)
  }

  return <ThemeContext value={{ theme, setTheme }}>{children}</ThemeContext>
}

// eslint-disable-next-line react/only-export-components
export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>')
  return ctx
}
