import { Alert, Platform } from 'react-native'
import { create } from 'zustand'
import i18n from '../i18n'
import { pageCovered } from './reader'

type Question = {
  title: string
  body?: string
  /** What the button does that says yes. */
  confirm: string
  /** "Cancel" by default; null when there is nothing to choose. */
  cancel?: string | null
  /** A plain go-ahead: nothing gets lost. */
  plain?: boolean
}

type Asked = Question & { cancel: string | null; plain: boolean; answer: (yes: boolean) => void }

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
    const answer = (yes: boolean) => () => {
      pageCovered(false)
      resolve(yes)
    }
    Alert.alert(title, body, [
      ...(cancel === null ? [] : [{ text: cancel, style: 'cancel' as const, onPress: answer(false) }]),
      { text: confirm, style: plain ? 'default' : 'destructive', onPress: answer(true) },
    ])
  })
}

/** Tells something in the phone's own way, with one button to close it. */
export const tell = (title: string, body?: string): Promise<boolean> =>
  ask({ title, body, confirm: i18n.t('photo.close'), cancel: null, plain: true })
