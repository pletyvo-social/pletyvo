import { Alert, Platform } from 'react-native'
import { create } from 'zustand'
import i18n from '../i18n'

type Question = {
  title: string
  body?: string
  /** What the button does that says yes. */
  confirm: string
  /** "Cancel" by default. */
  cancel?: string
  /** A plain go-ahead: nothing gets lost. */
  plain?: boolean
}

type Asked = Question & { cancel: string; plain: boolean; answer: (yes: boolean) => void }

/** Android's questions without an answer yet: <Questions> shows the first of them. */
export const useQuestions = create<{ waiting: Asked[] }>(() => ({ waiting: [] }))

/**
 * The phone's own question, in place of the web app's ConfirmDialog. No
 * answer, as with Android's back button, is a no. While a sheet is open, ask
 * once it has closed (`onClosed`).
 */
export function ask({ title, body, confirm, cancel = i18n.t('common.cancel'), plain = false }: Question): Promise<boolean> {
  return new Promise((resolve) => {
    if (Platform.OS === 'android') {
      const asked: Asked = {
        ...{ title, body, confirm, cancel, plain },
        answer(yes) {
          useQuestions.setState(({ waiting }) => ({ waiting: waiting.filter((each) => each !== asked) }))
          resolve(yes)
        },
      }
      useQuestions.setState(({ waiting }) => ({ waiting: [...waiting, asked] }))
      return
    }
    Alert.alert(title, body, [
      { text: cancel, style: 'cancel', onPress: () => resolve(false) },
      { text: confirm, style: plain ? 'default' : 'destructive', onPress: () => resolve(true) },
    ])
  })
}
