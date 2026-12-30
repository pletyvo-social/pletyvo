import type { InitOptions } from 'i18next'
import en from './locales/en.json'
import uk from './locales/uk.json'

export const languages = ['uk', 'en'] as const
export type Language = (typeof languages)[number]

export const resources = {
  uk: { translation: uk },
  en: { translation: en },
} as const

type WebWords = typeof uk
/** What `t()` takes. The phone app adds words of its own (app.ts). */
export interface Words extends WebWords {}

// Keys are checked against the Ukrainian file, which has every plural form.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation'
    resources: { translation: Words }
  }
}

/** What `init()` takes in every app; how the language is found is the app's own. */
export const i18nOptions = {
  resources,
  supportedLngs: languages,
  fallbackLng: 'en',
  nonExplicitSupportedLngs: true,
  interpolation: { escapeValue: false },
} satisfies InitOptions
