const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')
const { asked } = require('./shared-copies')

const config = getDefaultConfig(__dirname)
const app = path.join(__dirname, 'index.js')

config.resolver.resolveRequest = (context, given, platform) => {
  // The packages' tests, when they run on a phone (device-tests/run.tsx).
  if (given === 'vitest') return { type: 'sourceFile', filePath: path.join(__dirname, 'device-tests/vitest.ts') }
  const { name, fromApp } = asked(context.originModulePath, given)
  return context.resolveRequest(fromApp ? { ...context, originModulePath: app } : context, name, platform)
}

module.exports = config
