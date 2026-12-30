const path = require('node:path')
const reactNative = require('@react-native/jest-preset/jest/resolver.js')
const { asked } = require('./shared-copies')

/** React Native's own resolver, asked as Metro is (metro.config.js). */
module.exports = (given, options) => {
  const { name, fromApp } = asked(options.basedir + path.sep, given)
  return reactNative(name, fromApp ? { ...options, basedir: __dirname } : options)
}
