import { defaultTheme, themeById, themeTokens, type Theme, type ThemeType } from '@pletyvo/core/themes'

/*
 * The colour schemes (@pletyvo/core/themes) in the page: every colour is a
 * CSS custom property (see tokens.css), and `applyTheme()` gives them the
 * scheme's values. The last scheme is kept on this device, to paint the page
 * before the app loads (index.html).
 */

/** The browser's `color-scheme` for each type. */
const BROWSER_SCHEME: Record<ThemeType, string> = {
  light: 'light',
  dark: 'dark',
  universal: 'light dark',
}

const STORAGE_KEY = 'pletyvo.theme'
/**
 * What index.html paints before the app loads: the shown scheme's colours,
 * so a dark scheme doesn't flash light on every start.
 */
const PAINT_KEY = 'pletyvo.theme.paint'

export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement) {
  for (const token of themeTokens) {
    root.style.setProperty(`--color-${token}`, theme.colors[token])
  }
  root.style.colorScheme = BROWSER_SCHEME[theme.type]
  root.dataset.theme = theme.id
  root.ownerDocument.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.colors.header)
}

export function loadTheme(): Theme {
  return themeById(localStorage.getItem(STORAGE_KEY)) ?? defaultTheme
}

export function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme.id)
    localStorage.setItem(PAINT_KEY, JSON.stringify({ scheme: BROWSER_SCHEME[theme.type], colors: theme.colors }))
  } catch {
    // Storage full or off: the scheme still shows, only the next start paints the default first.
  }
}
