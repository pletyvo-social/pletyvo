const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')
const { makeEmojiLists } = require('./emoji-lists')
const { asked } = require('./shared-copies')

const config = getDefaultConfig(__dirname)
const app = path.join(__dirname, 'index.js')
const emojiLists = makeEmojiLists()

config.resolver.resolveRequest = (context, given, platform) => {
  // The packages' tests, when they run on a phone (device-tests/run.tsx).
  if (given === 'vitest') return { type: 'sourceFile', filePath: path.join(__dirname, 'device-tests/vitest.ts') }
  if (given in emojiLists) return { type: 'sourceFile', filePath: emojiLists[given] }
  const { name, fromApp } = asked(context.originModulePath, given)
  return context.resolveRequest(fromApp ? { ...context, originModulePath: app } : context, name, platform)
}

module.exports = config
