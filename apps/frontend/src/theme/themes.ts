/**
 * Colour schemes.
 *
 * Every colour in the UI comes from a CSS custom property (see tokens.css).
 * A scheme is just a set of values for those properties, so a user-chosen
 * palette later on only needs a new entry here (or one built at runtime)
 * and a call to `applyTheme`. The person's choice is kept on their account
 * (`colorScheme` in `/profiles/me/settings`, see accountColorScheme.ts) and
 * on this device, to paint the page before the app loads (index.html).
 */

export const themeTokens = [
  'bg',
  'surface',
  'surface-muted',
  'header',
  'header-control',
  'active',
  'neutral',
  'badge',
  'border',
  'text',
  'text-muted',
  'link',
  'link-hover',
  'like',
  'focus',
  /** The main button (publish, send) and its text. */
  'primary',
  'primary-hover',
  'on-primary',
  /** A pressed tab or chip. */
  'selected',
  /** Around text fields and selects. */
  'field-border',
  /** Shadows, the dim behind dialogs and over photos. */
  'shadow',
  /** Text on that dim over a photo. */
  'on-shadow',
  /** The banned picture (a ball of yarn on `neutral`): the ball and its thread, its eyes, its mouth. */
  'yarn',
  'yarn-eyes',
  'yarn-mouth',
] as const

export type ThemeToken = (typeof themeTokens)[number]

/**
 * What a scheme suits: a light or a dark setting, or both (`universal`).
 * It also picks the browser's own colours (scrollbars, form controls): a
 * universal scheme leaves those to the device's light or dark mode.
 */
export const themeTypes = ['light', 'dark', 'universal'] as const
export type ThemeType = (typeof themeTypes)[number]

export type Theme = {
  /** The backend's `colorScheme` (apps/backend/src/users/color-schemes.ts). */
  id: string
  /** i18n key under `theme.` for the theme name */
  nameKey: string
  type: ThemeType
  colors: Record<ThemeToken, string>
}

/** «Затишок»: sand, oak, beige, linen and a matte panel. Soft contrast, dark text only. */
export const zatyshok: Theme = {
  id: 'zatyshok',
  nameKey: 'zatyshok',
  type: 'light',
  colors: {
    bg: '#EFE9E1', // Льон
    surface: '#FAF7F2', // Матова панель
    'surface-muted': '#F3EDE5',
    header: '#D9C9B3', // Пісок
    'header-control': '#CDB592', // Дуб
    active: '#EADFD0', // Беж
    neutral: '#C9C3B6', // Сіре дерево
    badge: '#E4CDAE', // Бронза-беж
    border: '#E2D9CC',
    text: '#4A3F35', // Кавовий
    'text-muted': '#73665A',
    link: '#7E5A3A', // Горіх
    'link-hover': '#654630',
    like: '#8A5A3C',
    focus: '#7E5A3A',
    primary: '#D9C9B3',
    'primary-hover': '#CDB592',
    'on-primary': '#4A3F35',
    selected: '#D9C9B3',
    'field-border': '#E2D9CC',
    shadow: '#4A3F35',
    'on-shadow': '#FAF7F2',
    yarn: '#FAF7F2',
    'yarn-eyes': '#73665A',
    'yarn-mouth': '#4A3F35',
  },
}

/** «Жарина»: embers in a dark hearth. Warm browns, light text, an amber accent. */
export const zharyna: Theme = {
  id: 'zharyna',
  nameKey: 'zharyna',
  type: 'dark',
  colors: {
    bg: '#1E1915',
    surface: '#2A231D',
    'surface-muted': '#241E19',
    header: '#33291F',
    'header-control': '#4A3A2B',
    active: '#3A2E23',
    neutral: '#5A4F44',
    badge: '#6B4A2E',
    border: '#3D332A',
    text: '#EDE3D6',
    'text-muted': '#B8A895',
    link: '#E0A15E', // Жар
    'link-hover': '#F0B878',
    like: '#E07A4F',
    focus: '#E0A15E',
    primary: '#E0A15E',
    'primary-hover': '#F0B878',
    'on-primary': '#1E1915',
    selected: '#6B4A2E',
    'field-border': '#5A4F44',
    shadow: '#000000',
    'on-shadow': '#EDE3D6',
    yarn: '#EDE3D6',
    'yarn-eyes': '#5A4F44',
    'yarn-mouth': '#2A231D',
  },
}

export const themes: Theme[] = [zatyshok, zharyna]

export const defaultTheme = zatyshok

export function themeById(id: string | null | undefined): Theme | undefined {
  return themes.find((t) => t.id === id)
}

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
