import { Host, Switch } from '@expo/ui/jetpack-compose'
import { View } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'

type Props = { on: boolean; disabled?: boolean }

/**
 * Android's own switch, for its look alone: the line it stands in is what one
 * turns and what a screen reader names. React Native's is the one from before
 * Android 12, with a knob larger than its track.
 */
export function MaterialSwitch({ on, disabled = false }: Props) {
  const { colors } = useTheme().theme
  const turnedOn = { checkedThumbColor: colors.surface, checkedTrackColor: colors.link, checkedBorderColor: colors.link }
  const turnedOff = { uncheckedThumbColor: colors['text-muted'], uncheckedTrackColor: colors.bg, uncheckedBorderColor: colors['text-muted'] }
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
      <Host matchContents>
        {/* The line dims as a whole while it is off limits. */}
        <Switch
          value={on}
          enabled={!disabled}
          colors={{
            ...turnedOn,
            ...turnedOff,
            disabledCheckedThumbColor: turnedOn.checkedThumbColor,
            disabledCheckedTrackColor: turnedOn.checkedTrackColor,
            disabledCheckedBorderColor: turnedOn.checkedBorderColor,
            disabledUncheckedThumbColor: turnedOff.uncheckedThumbColor,
            disabledUncheckedTrackColor: turnedOff.uncheckedTrackColor,
            disabledUncheckedBorderColor: turnedOff.uncheckedBorderColor,
          }}
        />
      </Host>
    </View>
  )
}
