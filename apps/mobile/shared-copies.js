const path = require('node:path')

const packages = path.resolve(__dirname, '../../packages') + path.sep
/** One copy of each, the app's: the packages have their own, newer ones, for their tests. */
const FROM_APP = /^(react|react-native|i18next|react-i18next|zustand|@tanstack\/react-query)(\/|$)/

/**
 * How Metro and Jest read what the file `from` imports as `name`: the name
 * to look for, and whether to look for it from the app instead of from the
 * file. Only files of `packages/` are read differently.
 */
exports.asked = (from, name) => {
  if (!from.startsWith(packages)) return { name, fromApp: false }
  // The packages are TypeScript as Node reads it, where './x.js' is x.ts.
  return { name: /^\.\.?\/.*\.js$/.test(name) ? name.slice(0, -3) : name, fromApp: FROM_APP.test(name) }
}
