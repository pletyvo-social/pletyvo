import type { ThemeToken } from '@pletyvo/core/themes'
import { createContext, type Ref, use, useEffect } from 'react'
import { Platform, Text as NativeText, type TextInstance, type TextProps, type TextStyle } from 'react-native'
import { inHeading } from '../theme/growth'
import { textSizes } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { tellReader } from './reader'

const weights = { regular: '400', medium: '500', strong: '600', bold: '700' } as const satisfies Record<string, TextStyle['fontWeight']>
const tones = {
  text: 'text',
  muted: 'text-muted',
  link: 'link',
  like: 'like',
  onPrimary: 'on-primary',
  surface: 'surface',
} as const satisfies Record<string, ThemeToken>

type Props = TextProps & {
  size?: keyof typeof textSizes
  weight?: keyof typeof weights
  tone?: keyof typeof tones
  ref?: Ref<TextInstance>
}

const InText = createContext(false)

/** Around what is in a sheet. */
export const InSheet = createContext(false)

/**
 * Every word of the app. A `Text` inside another is a part of its line, and
 * takes from it what it doesn't say itself. Text grows with the size that is
 * set in the phone, so nothing around it has a fixed height.
 */
export function Text({ size, weight, tone, style, ...rest }: Props) {
  const { colors } = useTheme().theme
  const inText = use(InText)
  const shownTone = tone ?? (inText ? undefined : 'text')
  // The first text that can be selected takes the focus as a sheet opens, and Android marks it with a grey band.
  const marked = use(InSheet) && Platform.OS === 'android'
  const own: TextStyle = {
    ...(size || !inText ? textSizes[size ?? 'body'] : undefined),
    ...(weight && { fontWeight: weights[weight] }),
    ...(shownTone && { color: colors[tones[shownTone]] }),
  }
  return (
    <InText value={true}>
      <NativeText
        style={[own, style]}
        maxFontSizeMultiplier={size && size in inHeading ? inHeading[size as keyof typeof inHeading] : undefined}
        {...rest}
        {...(marked && { selectable: false })}
      />
    </InText>
  )
}

/** An outcome or an error: a screen reader says it by itself when it comes, and when it changes. */
export function LiveText({ children, ...rest }: Omit<Props, 'children'> & { children: string }) {
  useEffect(() => {
    if (Platform.OS === 'ios' && children) tellReader(children)
  }, [children])
  return (
    <Text accessibilityLiveRegion="polite" {...rest}>
      {children}
    </Text>
  )
}
