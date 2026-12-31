import type { Identity } from '@pletyvo/core/personas'
import { actorName } from '@pletyvo/core/views'
import { useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { open } from '../../shell/open'
import { IN_BUTTON } from '../../theme/growth'
import { radius, space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ActorAvatar } from '../../ui/ActorAvatar'
import { Button, pressedStyle } from '../../ui/Button'
import { spoken } from '../../ui/spoken'
import { Text } from '../../ui/Text'

type Props = {
  identities: Identity[]
  value: Identity
  onChange: (key: string) => void
  /** Where to make a new persona; left out when the group allows none. */
  newPersona?: string
  disabled?: boolean
}

/** "Post as:" the person, one of their personas, or the group. */
export function PostAsPicker({ identities, value, onChange, newPersona, disabled = false }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  return (
    <View style={styles.picker}>
      <Text size="small" tone="muted">
        {t('composer.postAs')}
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('composer.postAs')} style={styles.choices}>
        {identities.map(({ key, kind, actor, moderatorsOnly }) => {
          const checked = key === value.key
          const tag = kind === 'persona' ? t('post.chipPersona') : kind === 'group' && moderatorsOnly ? t('composer.tagGroup') : null
          return (
            <Pressable
              key={key}
              {...spoken('radio', { checked, disabled })}
              accessibilityLabel={[actorName(actor), tag].filter(Boolean).join(', ')}
              disabled={disabled}
              onPress={() => onChange(key)}
              style={({ pressed }) => [styles.choice, checked && styles.checked, pressed && pressedStyle, disabled && styles.off]}
            >
              <ActorAvatar actor={actor} size={28} />
              <Text size="small" weight="strong" numberOfLines={1} maxFontSizeMultiplier={IN_BUTTON} style={styles.name}>
                {actorName(actor)}
              </Text>
              {tag && (
                <Text size="tiny" tone="link" maxFontSizeMultiplier={IN_BUTTON}>
                  {tag}
                </Text>
              )}
            </Pressable>
          )
        })}
      </View>
      {newPersona && (
        <Button variant="quiet" size="sm" flush icon="plus" accessibilityRole="link" disabled={disabled} onPress={() => open(newPersona)}>
          {t('composer.newPersona')}
        </Button>
      )}
    </View>
  )
}

const useStyles = themed((color) => ({
  picker: { gap: space[1] },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    maxWidth: '100%',
    minHeight: TOUCH,
    paddingLeft: 6,
    paddingRight: space[3],
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.pill,
    backgroundColor: color.surface,
  },
  // Ringed as well: colour alone wouldn't tell everyone which it is.
  checked: { borderColor: color.link, backgroundColor: color.active, boxShadow: `inset 0 0 0 1px ${color.link}` },
  off: { opacity: 0.5 },
  name: { flexShrink: 1 },
}))
