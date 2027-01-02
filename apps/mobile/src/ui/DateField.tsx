import DateTimePicker from '@expo/ui/community/datetime-picker'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Platform, type PressableInstance, View } from 'react-native'
import { radius, space } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { Button, IconButton } from './Button'
import { Row } from './Row'
import { Sheet } from './Sheet'
import { LiveText, Text } from './Text'
import { useLead } from './useLead'

type Props = {
  label: string
  /** `YYYY-MM-DD`, or empty. So are all the days here. */
  value: string
  onChange: (day: string) => void
  /** The first and the last day to choose from. */
  min: string
  max: string
  /** Where the choice begins while there is none. */
  start: string
  error?: string
}

/** The time zone doesn't matter to a day: here it begins at the phone's own midnight, as its pickers have it. */
const toDate = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date)
}
const toDay = (date: Date) => [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
const pad = (part: number) => String(part).padStart(2, '0')

/** A day that one knows by heart, as a birthday, or none: chosen in the phone's own way, by a wheel on an iPhone and by typing it on Android. */
export function DateField({ label, value, onChange, min, max, start, error }: Props) {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const { theme } = useTheme()
  const [open, setOpen] = useState(false)
  /** What the wheel shows, before that is taken. */
  const [turned, setTurned] = useState(value)
  const row = useRef<PressableInstance>(null)
  const lead = useLead()
  const shown = value
    ? new Intl.DateTimeFormat(i18n.resolvedLanguage, { day: 'numeric', month: 'long', year: 'numeric' }).format(toDate(value))
    : t('phone.date.none')

  function take(day: string) {
    setOpen(false)
    onChange(day)
  }

  const picker = {
    display: 'spinner',
    minimumDate: toDate(min),
    maximumDate: toDate(max),
    accentColor: theme.colors.link,
    themeVariant: theme.type === 'universal' ? undefined : theme.type,
  } as const

  return (
    <View style={styles.field}>
      <Text size="small" weight="strong" accessibilityElementsHidden importantForAccessibility="no">
        {label}
      </Text>
      <View style={[styles.control, error !== undefined && styles.wrong]}>
        <View style={styles.day}>
          <Row
            ref={row}
            label={shown}
            color={value ? 'text' : 'text-muted'}
            name={`${label}, ${shown}`}
            onPress={() => {
              setTurned(value || start)
              setOpen(true)
            }}
          />
        </View>
        {value !== '' && (
          <IconButton
            icon="close"
            size={18}
            color="text-muted"
            label={t('phone.date.clear', { name: label })}
            onPress={() => {
              onChange('')
              lead(() => row.current)
            }}
          />
        )}
      </View>
      {error && (
        <LiveText size="tiny" weight="strong" tone="like">
          {error}
        </LiveText>
      )}
      {Platform.OS === 'android' ? (
        open && (
          <DateTimePicker
            {...picker}
            value={toDate(turned)}
            onValueChange={(_event, date) => take(toDay(date))}
            onDismiss={() => setOpen(false)}
            positiveButton={{ label: t('phone.done') }}
            negativeButton={{ label: t('common.cancel') }}
          />
        )
      ) : (
        <Sheet
          title={label}
          open={open}
          onClose={() => setOpen(false)}
          foot={<Button onPress={() => take(turned)}>{t('phone.done')}</Button>}
        >
          <DateTimePicker
            {...picker}
            value={toDate(turned)}
            locale={i18n.resolvedLanguage}
            style={styles.wheel}
            onValueChange={(_event, date) => setTurned(toDay(date))}
          />
        </Sheet>
      )}
    </View>
  )
}

const useStyles = themed((color) => ({
  field: { gap: 6 },
  control: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    borderWidth: 1,
    borderColor: color['field-border'],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.bg,
  },
  wrong: { borderColor: color.like },
  day: { flex: 1, paddingLeft: space[3] },
  /** As wide as the system draws it, whatever there is room for. */
  wheel: { width: 320, alignSelf: 'center' },
}))
