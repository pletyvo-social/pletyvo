import type { Language } from '@pletyvo/i18n'
import { languages } from '@pletyvo/i18n'
import { Stack } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet } from 'react-native'
import { pickLanguage } from '../../i18n'
import { useBar } from '../../shell/bar'
import { barWithName } from '../../shell/Header'
import { useSplashOver } from '../../shell/splash'
import { IN_BAR } from '../../theme/growth'
import { space, TOUCH } from '../../theme/sizes'
import { pressedStyle } from '../../ui/Button'
import { Choice } from '../../ui/Choice'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'
import { Sheet } from '../../ui/Sheet'
import { Text } from '../../ui/Text'
import { ServerProvider } from './ServerProvider'

/** The pages for whoever isn't signed in: one server for all of them, and the language in the first one's bar. */
export function AuthPages() {
  const { t, i18n } = useTranslation()
  const bar = useBar()
  const [picking, setPicking] = useState(false)
  const language = i18n.resolvedLanguage as Language
  const spoken = t(`languages.${language}`)
  useSplashOver()

  return (
    <ServerProvider>
      <Stack screenOptions={bar}>
        <Stack.Screen
          name="login"
          options={{
            title: t('auth.login.title'),
            ...barWithName(<Logo />),
            headerRight: () => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t('settings.language')}, ${spoken}`}
                onPress={() => setPicking(true)}
                style={({ pressed }) => [styles.language, pressed && pressedStyle]}
              >
                <Text maxFontSizeMultiplier={IN_BAR}>{spoken}</Text>
                <Icon name="chevronDown" size={18} most={IN_BAR} />
              </Pressable>
            ),
          }}
        />
        <Stack.Screen name="register" options={{ title: t('auth.register.title') }} />
        <Stack.Screen name="server" options={{ title: t('phone.server.title') }} />
      </Stack>
      <Sheet title={t('settings.language')} open={picking} onClose={() => setPicking(false)}>
        <Choice
          label={t('settings.language')}
          value={language}
          options={languages.map((value) => ({ value, label: t(`languages.${value}`) }))}
          onChange={(picked) => {
            setPicking(false)
            void pickLanguage(picked)
          }}
        />
      </Sheet>
    </ServerProvider>
  )
}

const styles = StyleSheet.create({
  language: { flexDirection: 'row', alignItems: 'center', gap: space[1], minHeight: TOUCH, paddingHorizontal: space[2] },
})
