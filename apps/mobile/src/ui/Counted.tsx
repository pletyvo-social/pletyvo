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
