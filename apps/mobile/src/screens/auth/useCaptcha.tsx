import Hcaptcha from '@hcaptcha/react-native-hcaptcha/Hcaptcha'
import { type ReactNode, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Keyboard, Modal, View } from 'react-native'
import { currentServer } from '../../device/settings'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'

type Captcha = {
  /** Null when the person closed it, or it didn't load. Each token is good for one request. */
  ask: () => Promise<string | null>
  /** To be put on the page. */
  view: ReactNode
}

/**
 * hCaptcha, for the servers that want it. It runs as the form is sent and
 * shows itself only when it has a task for the person. Its page and script
 * come from hcaptcha.com, only while it runs.
 */
export function useCaptcha(siteKey: string | undefined): Captcha {
  const { i18n } = useTranslation()
  const styles = useStyles()
  const { theme } = useTheme()
  const [asked, setAsked] = useState<{ answer: (token: string | null) => void } | null>(null)

  const ask = useCallback(() => {
    Keyboard.dismiss()
    return new Promise<string | null>((resolve) => {
      setAsked({
        answer: (token) => {
          setAsked(null)
          resolve(token)
        },
      })
    })
  }, [])

  const view = asked && siteKey && (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => asked.answer(null)}>
      <View style={styles.ground}>
        <Hcaptcha
          siteKey={siteKey}
          // A key can be bound to its site: the page passes for one of that server's.
          url={currentServer()}
          size="invisible"
          languageCode={i18n.language}
          theme={theme.type === 'dark' ? 'dark' : 'light'}
          sentry={false}
          showLoading
          closableLoading
          loadingIndicatorColor={theme.colors.surface}
          backgroundColor="transparent"
          onMessage={(event) => {
            const { data } = event.nativeEvent
            // The task is on the screen now.
            if (data === 'open') return
            event.markUsed?.()
            asked.answer(event.success ? data : null)
          }}
        />
      </View>
    </Modal>
  )
  return { ask, view }
}

const useStyles = themed((color) => ({
  ground: { flex: 1, backgroundColor: `${color.shadow}99` },
}))
