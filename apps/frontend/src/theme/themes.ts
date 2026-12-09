/**
 * Colour themes.
 *
 * Every colour in the UI comes from a CSS custom property (see tokens.css).
 * A theme is just a set of values for those properties, so a user-chosen
 * palette later on only needs a new entry here (or one built at runtime)
 * and a call to `applyTheme`.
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
] as const

export type ThemeToken = (typeof themeTokens)[number]

export type Theme = {
  id: string
  /** i18n key under `theme.` for the theme name */
  nameKey: string
  colors: Record<ThemeToken, string>
}

/** «Затишок»: sand, oak, beige, linen and a matte panel. Soft contrast, dark text only. */
export const zatyshok: Theme = {
  id: 'zatyshok',
  nameKey: 'zatyshok',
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
  },
}

export const themes: Theme[] = [zatyshok]

const STORAGE_KEY = 'pletyvo.theme'

export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement) {
  for (const token of themeTokens) {
    root.style.setProperty(`--color-${token}`, theme.colors[token])
  }
  root.dataset.theme = theme.id
}

export function loadTheme(): Theme {
  const id = localStorage.getItem(STORAGE_KEY)
  return themes.find((t) => t.id === id) ?? zatyshok
}

export function saveTheme(theme: Theme) {
  localStorage.setItem(STORAGE_KEY, theme.id)
}
