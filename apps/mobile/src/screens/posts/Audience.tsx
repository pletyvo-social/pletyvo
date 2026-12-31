import { POST_VISIBILITIES, type PostPlace } from '@pletyvo/core/posts'
import type { PostVisibility } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable } from 'react-native'
import { IN_BUTTON } from '../../theme/growth'
import { radius, space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'
import { Choice } from '../../ui/Choice'
import { Icon, type IconName } from '../../ui/Icon'
import { Sheet } from '../../ui/Sheet'
import { Text } from '../../ui/Text'

type Props = {
  place: PostPlace
  value: PostVisibility
  onChange: (audience: PostVisibility) => void
  disabled?: boolean
}

/** Who will see a post, all the choices in view, each with what it means. */
export function AudienceChoice({ place, value, onChange, disabled }: Props) {
  const { t } = useTranslation()
  return (
    <Choice
      value={value}
      options={POST_VISIBILITIES.map((audience) => ({
        value: audience,
        label: t(`visibility.${place}.${audience}`),
        hint: audience === 'public' ? undefined : t(`visibility.explain.${place}.${audience}`),
        disabled,
      }))}
      onChange={onChange}
    />
  )
}

/** The same in little room, among the buttons of a form: who it is now, and the rest in a sheet. */
export function Audience({ place, value, onChange, disabled = false }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const [open, setOpen] = useState(false)
  const chosen = t(`visibility.${place}.${value}`)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('phone.audience')}, ${chosen}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.chip, pressed && pressedStyle, disabled && styles.off]}
      >
        <Icon name={iconOf(value, place)} size={18} color="text-muted" />
        <Text size="small" weight="medium" maxFontSizeMultiplier={IN_BUTTON} style={styles.words}>
          {chosen}
        </Text>
        <Icon name="chevronDown" size={16} color="text-muted" />
      </Pressable>
      <Sheet title={t('phone.audience')} open={open} onClose={() => setOpen(false)}>
        <AudienceChoice
          place={place}
          value={value}
          onChange={(audience) => {
            setOpen(false)
            onChange(audience)
          }}
        />
      </Sheet>
    </>
  )
}

/** A lock where not everyone may read it, as beside the post itself. */
function iconOf(audience: PostVisibility, place: PostPlace): IconName {
  if (audience === 'public') return 'globe'
  if (audience === 'followers') return 'lock'
  return place === 'group' ? 'groups' : 'me'
}

const useStyles = themed((color) => ({
  chip: {
    flexDirection: 'row',
    flexShrink: 1,
    alignItems: 'center',
    gap: 6,
    minHeight: TOUCH,
    paddingHorizontal: 10,
    paddingVertical: space[1],
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.sm,
    borderCurve: 'continuous',
  },
  words: { flexShrink: 1 },
  off: { opacity: 0.5 },
}))
