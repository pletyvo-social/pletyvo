import { type LinkTarget, linkTarget } from '@pletyvo/core/linkTarget'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable } from 'react-native'
import { openLink } from '../shell/open'
import { TOUCH } from '../theme/sizes'
import { pressedStyle } from './Button'
import { LinkSheet } from './LinkSheet'
import { Text } from './Text'

type Props = {
  /** The name that someone gave it. */
  words: string
  href: string
}

/** A link by itself, under a name of someone's own. It opens as those in a post do: held, or with misleading words, it shows its address first. */
export function OutLink({ words, href }: Props) {
  const { t } = useTranslation()
  const to = useMemo(() => linkTarget(words, href), [words, href])
  const [asked, setAsked] = useState<LinkTarget | null>(null)
  if (!to) return <Text size="small">{words}</Text>
  const show = () => setAsked(to)
  return (
    <>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={words}
        accessibilityActions={[{ name: 'longpress', label: t('phone.link.show') }]}
        onAccessibilityAction={show}
        onLongPress={show}
        onPress={() => (to.ask ? show() : openLink(to.address))}
        hitSlop={(TOUCH - LINE) / 2}
        style={({ pressed }) => pressed && pressedStyle}
      >
        <Text size="small" weight="strong" tone="link">
          {words}
        </Text>
      </Pressable>
      <LinkSheet link={asked} onClose={() => setAsked(null)} />
    </>
  )
}

/** How high it is. */
const LINE = 18
