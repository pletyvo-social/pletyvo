import { i18nOptions } from '@pletyvo/i18n'
import i18n from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import { initReactI18next } from 'react-i18next'

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    ...i18nOptions,
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'pletyvo.lang',
      caches: ['localStorage'],
    },
  })

function syncHtmlLang(lng: string) {
  document.documentElement.lang = lng
}

syncHtmlLang(i18n.resolvedLanguage ?? 'en')
i18n.on('languageChanged', syncHtmlLang)

export default i18n
