import '@pletyvo/api-client/test/device'
import { i18nOptions } from '@pletyvo/i18n'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import './messageDevice'

/* Runs before each file of tests: what an app does as it starts. */

await i18n.use(initReactI18next).init({ ...i18nOptions, lng: 'en' })
