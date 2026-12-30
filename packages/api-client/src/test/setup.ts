import { i18nOptions } from '@pletyvo/i18n'
import i18n from 'i18next'
import './device'

/* Runs before each file of tests: what an app does as it starts. */

await i18n.init({ ...i18nOptions, lng: 'en' })
