const { execFileSync } = require('node:child_process')

/** What `code` prints, run in a Node of its own: Jest can't read what the build tools read. */
const inNode = (code) => JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: __dirname, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))

test('the emoji lists are the web’s, row for row', () => {
  const web = inNode(`
    const { emojiLanguages, emojiRows } = require('@pletyvo/i18n/emoji-rows')
    console.log(JSON.stringify(Object.fromEntries(emojiLanguages.map((one) => [one, emojiRows(one)]))))
  `)
  expect(web.uk.length).toBeGreaterThan(1800)
  expect(require('virtual:emoji/uk')).toEqual(web.uk)
  expect(require('virtual:emoji/en')).toEqual(web.en)
})

test('the app’s bundler finds the same lists, and everything else as before', () => {
  const found = inNode(`
    const { resolver } = require('./metro.config')
    const context = { originModulePath: __dirname + '/index.js', resolveRequest: (_, name) => ({ type: 'elsewhere', name }) }
    console.log(JSON.stringify(['virtual:emoji/uk', 'virtual:emoji/en', 'react'].map((name) => resolver.resolveRequest(context, name, 'ios'))))
  `)
  expect(found.map(({ type }) => type)).toEqual(['sourceFile', 'sourceFile', 'elsewhere'])
  expect(require(found[0].filePath)).toEqual(require('virtual:emoji/uk'))
  expect(require(found[1].filePath)).toEqual(require('virtual:emoji/en'))
})
