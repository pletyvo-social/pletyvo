import { leftToSay } from '@pletyvo/core/useProfileForm'
import { useTranslation } from 'react-i18next'
import { Text } from './Text'

/** "7 / 100", beside the label of a field. */
export function Counted({ value, max }: { value: number; max: number }) {
  const over = value > max
  return (
    <Text size="tiny" weight={over ? 'strong' : 'regular'} tone={over ? 'like' : 'muted'} style={{ fontVariant: ['tabular-nums'] }}>
      {`${value} / ${max}`}
    </Text>
  )
}

/** How many more characters fit into a field, beside its label: only once they are few. */
export function LeftToSay({ value, max }: { value: string; max: number }) {
  const { t } = useTranslation()
  const left = leftToSay(value, max)
  if (left === null) return null
  return (
    <Text size="tiny" tone="muted" accessibilityLabel={t('composer.left', { count: left })} style={{ fontVariant: ['tabular-nums'] }}>
      {left}
    </Text>
  )
}
