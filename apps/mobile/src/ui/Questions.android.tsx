import { AlertDialog, Host, Text, TextButton } from '@expo/ui/jetpack-compose'
import type { TextStyle } from 'react-native'
import { textSizes } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { useQuestions } from './ask'

/** The app's sizes, as Compose takes them. */
const text = ({ fontSize, lineHeight }: TextStyle, fontWeight: '400' | '600') => ({ fontSize, lineHeight, fontWeight })

/**
 * Android's own dialog for `ask()`, in the scheme's colours. React Native's
 * `Alert` there has none of them, and shows "Delete" as it shows "Cancel".
 */
export function Questions() {
  const { colors } = useTheme().theme
  const [asked] = useQuestions((state) => state.waiting)
  if (!asked) return null
  const { title, body, cancel, confirm, plain, answer } = asked
  return (
    <Host style={{ position: 'absolute', inset: 0 }} pointerEvents="none">
      <AlertDialog
        colors={{ containerColor: colors.surface, titleContentColor: colors.text, textContentColor: colors.text }}
        onDismissRequest={() => answer(false)}
      >
        <AlertDialog.Title>
          <Text style={text(textSizes.heading, '600')}>{title}</Text>
        </AlertDialog.Title>
        {body && (
          <AlertDialog.Text>
            <Text style={text(textSizes.body, '400')}>{body}</Text>
          </AlertDialog.Text>
        )}
        {cancel !== null && (
          <AlertDialog.DismissButton>
            <TextButton colors={{ contentColor: colors.text }} onClick={() => answer(false)}>
              <Text style={text(textSizes.body, '600')}>{cancel}</Text>
            </TextButton>
          </AlertDialog.DismissButton>
        )}
        <AlertDialog.ConfirmButton>
          <TextButton colors={{ contentColor: plain ? colors.link : colors.like }} onClick={() => answer(true)}>
            <Text style={text(textSizes.body, '600')}>{confirm}</Text>
          </TextButton>
        </AlertDialog.ConfirmButton>
      </AlertDialog>
    </Host>
  )
}
