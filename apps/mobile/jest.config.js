const { makeEmojiLists } = require('./emoji-lists')

/** Jest for the app alone: React Native's own test tools need it. The packages have Vitest. */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['**/*.test.{js,ts,tsx}'],
  // Tests that run inside the app on a phone (scripts/device-tests.mjs), and what Expo makes.
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/device-tests/', '<rootDir>/ios/', '<rootDir>/android/', '<rootDir>/build/'],
  resolver: '<rootDir>/jest-resolver.js',
  moduleNameMapper: Object.fromEntries(Object.entries(makeEmojiLists()).map(([name, file]) => [`^${name}$`, file])),
  setupFiles: ['react-native-gesture-handler/jestSetup', '@shopify/flash-list/jestSetup', '<rootDir>/src/test/phone.ts'],
  // What comes as ES modules or with Flow types is compiled for the tests.
  transformIgnorePatterns: [
    '/node_modules/(?!(\\.pnpm|(jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo|expo-.*|@formatjs|@noble|standard-navigation|@shopify/flash-list))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
}
