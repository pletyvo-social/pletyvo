/*
 * What the phone's JavaScript engine (Hermes) leaves out of `Intl`: plural
 * forms, "5 minutes ago" and "Olena, Andrii and Marko", in the app's two
 * languages. A new language needs its three files here too.
 */
import '@formatjs/intl-getcanonicallocales/polyfill.js'
import '@formatjs/intl-locale/polyfill.js'
import '@formatjs/intl-pluralrules/polyfill.js'
import '@formatjs/intl-pluralrules/locale-data/en.js'
import '@formatjs/intl-pluralrules/locale-data/uk.js'
import '@formatjs/intl-relativetimeformat/polyfill.js'
import '@formatjs/intl-relativetimeformat/locale-data/en.js'
import '@formatjs/intl-relativetimeformat/locale-data/uk.js'
import '@formatjs/intl-listformat/polyfill.js'
import '@formatjs/intl-listformat/locale-data/en.js'
import '@formatjs/intl-listformat/locale-data/uk.js'
