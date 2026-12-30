import type { Language } from '@pletyvo/i18n'
import { render, screen } from '@testing-library/react-native'
import type { ReactElement } from 'react'
import type { RefreshControlProps } from 'react-native'
import i18n from '../i18n'
import { ThemeProvider } from '../theme/ThemeProvider'

/** Puts a part of the app on the screen, in its colours and in one of its languages. */
export async function show(part: ReactElement, language: Language = 'en') {
  await i18n.changeLanguage(language)
  return render(part, { wrapper: ThemeProvider })
}

/** The circle at the top of a page that can be pulled down: whether it turns, and what a pull calls. */
export function pullCircle(): RefreshControlProps {
  const parts = screen.root ? [screen.root, ...screen.root.queryAll(() => true)] : []
  const page = parts.find((part) => part.props.refreshControl)
  if (!page) throw new Error('No page here can be pulled down')
  return page.props.refreshControl.props
}
