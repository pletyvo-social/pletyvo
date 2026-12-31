import { i18nOptions, type Language, languages } from '@pletyvo/i18n'
import { appWords } from '@pletyvo/i18n/app'
import { getLocales } from 'expo-localization'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { settings } from './device/settings'

const LANGUAGE = 'language'

const spoken = (code: string | null): code is Language => languages.some((language) => language === code)

/** The person's pick, or else the first of the phone's languages that the app speaks. */
function language(): Language {
  const codes = [settings.get(LANGUAGE), ...getLocales().map(({ languageCode }) => languageCode)]
  return codes.find(spoken) ?? 'en'
}

void i18n.use(initReactI18next).init({ ...i18nOptions, resources: appWords, lng: language() })

export async function pickLanguage(picked: Language): Promise<void> {
  settings.set(LANGUAGE, picked)
  await i18n.changeLanguage(picked)
}

export default i18n
