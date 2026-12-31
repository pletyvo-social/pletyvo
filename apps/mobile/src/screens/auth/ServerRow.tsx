import { Trans, useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { useStacked } from '../../theme/growth'
import { radius, space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { open } from '../../shell/open'
import { pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Text } from '../../ui/Text'
import { useServer } from './ServerProvider'

/** Whose server the page is about, always in view above its fields, and the way to another one. */
export function ServerRow({ said }: { said: 'auth.login.subtitle' | 'auth.register.subtitle' }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { host, answer, busy } = useServer()
  // Its own name comes from the server: below the address, never in place of it.
  const name = answer.at === 'ready' && answer.info.name !== host ? answer.info.name : null
  const words = t(said, { host }).replaceAll(/<\/?b>/g, '')
  const stacked = useStacked()
  const change = (
    <Text size="small" weight="strong" tone="link">
      {t('phone.server.change')}
    </Text>
  )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[words, name, t('phone.server.change')].filter(Boolean).join('. ')}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={() => open('/server')}
      style={({ pressed }) => [styles.row, pressed && pressedStyle, busy && styles.off]}
    >
      <Icon name="globe" size={20} color="link" />
      <View testID="server" style={styles.words}>
        <Text>
          <Trans i18nKey={said} values={{ host }} components={{ b: <Text weight="strong" /> }} />
        </Text>
        {name && (
          <Text size="small" numberOfLines={1}>
            {name}
          </Text>
        )}
        {stacked && change}
      </View>
      {!stacked && change}
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    minHeight: TOUCH,
    paddingVertical: space[2],
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.active,
  },
  words: { flex: 1, gap: 2 },
  off: { opacity: 0.6 },
}))
