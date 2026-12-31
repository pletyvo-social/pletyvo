import { useInstance } from '@pletyvo/core/instance'
import { Trans, useTranslation } from 'react-i18next'
import { Linking, View } from 'react-native'
import { open } from '../../shell/open'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { Icon, type IconName } from '../../ui/Icon'
import { Text } from '../../ui/Text'

const POINTS = [
  { icon: 'clock', key: 'chrono' },
  { icon: 'globe', key: 'federated' },
  { icon: 'shield', key: 'private' },
] as const satisfies { icon: IconName; key: string }[]

const LINKS = {
  about: 'https://pletyvo.social',
  docs: 'https://docs.pletyvo.social',
  source: 'https://github.com/pletyvo-social/pletyvo',
} as const

/** A word about Pletyvo and about the server, for whoever is here for the first time. */
export function Intro() {
  const { t } = useTranslation()
  const styles = useStyles()
  const server = useInstance()
  return (
    <View style={styles.intro}>
      <Text size="heading" weight="bold" accessibilityRole="header">
        {t('auth.intro.tagline')}
      </Text>
      {POINTS.map(({ icon, key }) => (
        <View key={key} accessible style={styles.point}>
          <View style={styles.circle}>
            <Icon name={icon} size={20} color="link" />
          </View>
          <View style={styles.words}>
            <Text weight="strong">{t(`auth.intro.${key}.title`)}</Text>
            <Text tone="muted">{t(`auth.intro.${key}.text`)}</Text>
          </View>
        </View>
      ))}
      {server.description && <Text>{server.description}</Text>}
      {server.userCount !== undefined && (
        <Text tone="muted">
          <Trans i18nKey="auth.intro.people" count={server.userCount} components={{ b: <Text weight="strong" /> }} />
        </Text>
      )}
      <View style={styles.links}>
        {server.rules.length > 0 && (
          <Button variant="quiet" size="sm" onPress={() => open('/rules')}>
            {t('auth.serverRules')}
          </Button>
        )}
        {(['about', 'docs', 'source'] as const).map((key) => (
          <Button key={key} variant="quiet" size="sm" accessibilityRole="link" onPress={() => void Linking.openURL(LINKS[key])}>
            {t(`auth.footer.${key}`)}
          </Button>
        ))}
      </View>
    </View>
  )
}

const useStyles = themed((color) => ({
  intro: { gap: space[4], paddingHorizontal: space[4], paddingTop: space[4] },
  point: { flexDirection: 'row', gap: space[3] },
  circle: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: color.active,
  },
  words: { flex: 1, gap: 2 },
  // The words of its links line up with the text above.
  links: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -14 },
}))
