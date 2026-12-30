import { useState } from 'react'
import { Platform, Switch, View } from 'react-native'
import { useGrowth } from '../theme/growth'
import { radius, space } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { Icon } from './Icon'
import { MaterialSwitch } from './MaterialSwitch'
import { Line, Row } from './Row'
import { Sheet } from './Sheet'
import { Text } from './Text'

export type Option<T extends string> = { value: T; label: string; hint?: string; disabled?: boolean }

type ChoiceProps<T extends string> = {
  /** What is chosen, for a screen reader: the heading above says it to the others. */
  label: string
  value: T
  options: readonly Option<T>[]
  onChange: (value: T) => void
}

/** One of several, all of them in view. */
export function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  const styles = useStyles()
  const growth = useGrowth()
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option) => {
        const checked = option.value === value
        return (
          <Row
            key={option.value}
            role="radio"
            label={option.label}
            hint={option.hint}
            checked={checked}
            disabled={option.disabled}
            onPress={() => onChange(option.value)}
            mark={
              <View style={[styles.mark, styles.ring, square(MARK * growth), checked && styles.on]}>
                {checked && <View style={[styles.dot, square(8 * growth)]} />}
              </View>
            }
          />
        )
      })}
    </View>
  )
}

/** One of several in little room: a field with what is chosen, and the rest in a sheet. */
export function Select<T extends string>({ label, value, options, onChange, disabled }: ChoiceProps<T> & { disabled?: boolean }) {
  const styles = useStyles()
  const [open, setOpen] = useState(false)
  const chosen = options.find((option) => option.value === value)?.label ?? ''
  return (
    <>
      <View style={styles.field}>
        <Text size="small" weight="strong" accessibilityElementsHidden importantForAccessibility="no">
          {label}
        </Text>
        <View style={styles.select}>
          <Row
            label={chosen}
            name={`${label}, ${chosen}`}
            disabled={disabled}
            onPress={() => setOpen(true)}
            end={<Icon name="chevronDown" size={18} color="text-muted" />}
          />
        </View>
      </View>
      <Sheet title={label} open={open} onClose={() => setOpen(false)}>
        <Choice
          label={label}
          value={value}
          options={options}
          onChange={(picked) => {
            setOpen(false)
            onChange(picked)
          }}
        />
      </Sheet>
    </>
  )
}

type OnOffProps = { label: string; hint?: string; disabled?: boolean; onChange: (on: boolean) => void }

/** A box to tick: agreeing to something, or an addition to what is about to happen. */
export function CheckRow({ label, hint, checked, disabled, onChange }: OnOffProps & { checked: boolean }) {
  const styles = useStyles()
  const growth = useGrowth()
  return (
    <Row
      role="checkbox"
      label={label}
      hint={hint}
      checked={checked}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      mark={
        <View style={[styles.mark, styles.box, square(MARK * growth), checked && styles.on]}>
          {checked && <Icon name="check" size={16} color="surface" />}
        </View>
      }
    />
  )
}

/** A setting that is on or off from now on. On Android its whole line turns it, as in the phone's own settings. */
export function SwitchRow({ label, hint, on, disabled, onChange }: OnOffProps & { on: boolean }) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  if (Platform.OS === 'android') {
    const knob = <MaterialSwitch on={on} disabled={disabled} />
    return <Row role="switch" label={label} hint={hint} checked={on} disabled={disabled} onPress={() => onChange(!on)} mark={knob} />
  }
  const knob = (
    <Switch
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      value={on}
      disabled={disabled}
      onValueChange={onChange}
      trackColor={{ true: colors.link, false: colors.neutral }}
      thumbColor={colors.surface}
      ios_backgroundColor={colors.neutral}
      // React Native puts it at the top of its line.
      style={styles.middle}
    />
  )
  return <Line label={label} hint={hint} mark={knob} />
}

const MARK = 22
const square = (side: number) => ({ width: side, height: side })

const useStyles = themed((color) => ({
  mark: {
    borderWidth: 2,
    borderColor: color['text-muted'],
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: { borderRadius: radius.pill },
  box: { borderRadius: 6 },
  on: { borderColor: color.link, backgroundColor: color.link },
  dot: { borderRadius: radius.pill, backgroundColor: color.surface },
  field: { gap: 6 },
  select: {
    minHeight: 46,
    paddingHorizontal: space[3],
    borderWidth: 1,
    borderColor: color['field-border'],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.bg,
  },
  middle: { alignSelf: 'center' },
}))
