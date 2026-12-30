import { resources } from './index'
import en from './locales/en.app.json'
import uk from './locales/uk.app.json'

/*
 * What the phone app says. The *.app.json files hold only what differs from
 * the web app: other words for the same keys, null for what a phone never
 * says (the offer to install the app, say), and under `phone` what only the
 * phone app says.
 */

type PhoneWords = Pick<typeof uk, 'phone'>
declare module './index' {
  interface Words extends PhoneWords {}
}

type Tree = { [key: string]: unknown }
const isTree = (value: unknown): value is Tree => typeof value === 'object' && value !== null && !Array.isArray(value)

function over(web: Tree, phone: Tree): Tree {
  const words = { ...web }
  for (const [key, own] of Object.entries(phone)) {
    if (own === null) delete words[key]
    else words[key] = isTree(own) ? over(isTree(web[key]) ? web[key] : {}, own) : own
  }
  return words
}

/** The web app's words with the phone's over them. */
const both = <T extends Tree>(web: T, phone: Tree) => ({ translation: over(web, phone) as T & PhoneWords })

export const appWords = {
  uk: both(resources.uk.translation, uk),
  en: both(resources.en.translation, en),
}
