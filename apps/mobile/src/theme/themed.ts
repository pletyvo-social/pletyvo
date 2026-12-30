import type { Theme } from '@pletyvo/core/themes'
import { StyleSheet } from 'react-native'
import { useTheme } from './ThemeProvider'

type Styles = Parameters<typeof StyleSheet.create>[0]

/**
 * The styles of a file, in the scheme on the screen. They are made once for
 * each scheme:
 *
 *   const useStyles = themed((color) => ({ page: { backgroundColor: color.bg } }))
 */
export function themed<T extends Styles>(make: (color: Theme['colors']) => T & Styles): () => Readonly<T> {
  const made = new WeakMap<Theme, Readonly<T>>()
  return function useStyles() {
    const { theme } = useTheme()
    let styles = made.get(theme)
    if (!styles) made.set(theme, (styles = StyleSheet.create<T>(make(theme.colors))))
    return styles
  }
}
