import type { LinkTarget } from '@pletyvo/core/linkTarget'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { hostHere, openLink } from '../shell/open'
import { space } from '../theme/sizes'
import { Button } from './Button'
import { Sheet } from './Sheet'
import { LiveText, Text } from './Text'
import { useCopy } from './useCopy'

type Props = {
  /** The link that was held, or whose words may mislead; null for none. */
  link: LinkTarget | null
  onClose: () => void
}

/** Where a link leads, in full, before it is opened: a phone has no other place to show it. */
export function LinkSheet({ link, onClose }: Props) {
  const { t } = useTranslation()
  const { copied, copy } = useCopy()
  // Its address stays in the sheet while that slides away.
  const [last, setLast] = useState(link)
  if (link && link !== last) setLast(link)
  const wanted = useRef(false)
  const here = hostHere()

  return (
    <Sheet
      title={t('messages.link.title')}
      open={link !== null}
      onClose={onClose}
      onClosed={() => {
        if (wanted.current && last) openLink(last.address)
        wanted.current = false
      }}
    >
      {last && (
        <>
          {last.host !== here && (
            <View style={{ gap: space[1] }}>
              <Text>{t('messages.link.body', { server: here })}</Text>
              <Text size="heading" weight="strong" selectable>
                {last.shown.host}
              </Text>
            </View>
          )}
          <View style={{ gap: space[1] }}>
            <Text tone="muted">{t('messages.link.address')}</Text>
            <Text selectable>{last.shown.address}</Text>
          </View>
          <Button
            onPress={() => {
              wanted.current = true
              onClose()
            }}
          >
            {t('messages.link.open')}
          </Button>
          <Button variant="secondary" icon={copied === 'done' ? 'check' : 'link'} onPress={() => copy(last.address)}>
            {t('phone.link.copy')}
          </Button>
          {copied !== 'no' && (
            <LiveText tone={copied === 'failed' ? 'like' : 'muted'} style={{ textAlign: 'center' }}>
              {t(copied === 'done' ? 'phone.link.copied' : 'phone.link.copyFailed')}
            </LiveText>
          )}
        </>
      )}
    </Sheet>
  )
}
