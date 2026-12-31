const path = require('node:path')
const reactNative = require('@react-native/jest-preset/jest/resolver.js')
const reanimated = require('react-native-reanimated/jest/resolver')
const { asked } = require('./shared-copies')

/** The router's test tools put stand-ins in place of other libraries, Reanimated's among them, in which nothing moves. */
const STAND_INS = path.join('expo-router', 'build', 'testing-library')

/** The resolvers of React Native and of Reanimated, asked as Metro is (metro.config.js). */
module.exports = (given, options) => {
  if (given === './mocks' && options.basedir.endsWith(STAND_INS)) return path.join(__dirname, 'src/test/links.ts')
  const { name, fromApp } = asked(options.basedir + path.sep, given)
  const { defaultResolver } = options
  return reanimated(name, {
    ...options,
    ...(fromApp && { basedir: __dirname }),
    defaultResolver: (request, changed) => reactNative(request, { ...changed, defaultResolver }),
  })
}
