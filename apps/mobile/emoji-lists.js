const fs = require('node:fs')
const path = require('node:path')
const { emojiLanguages, emojiRows } = require('@pletyvo/i18n/emoji-rows')

/*
 * The emoji of the pickers, which the app asks for as `virtual:emoji/uk` and
 * `virtual:emoji/en`: the web app's lists, from the same code. Metro and Jest
 * read files, so both lists are written to `build/emoji` when one of them starts.
 */

const folder = path.join(__dirname, 'build/emoji')

/** Writes each list, unless it is there as it should be. Answers with the file of each name. */
exports.makeEmojiLists = () => {
  fs.mkdirSync(folder, { recursive: true })
  return Object.fromEntries(
    emojiLanguages.map((language) => {
      const file = path.join(folder, `${language}.json`)
      const list = JSON.stringify(emojiRows(language))
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== list) fs.writeFileSync(file, list)
      return [`virtual:emoji/${language}`, file]
    }),
  )
}
