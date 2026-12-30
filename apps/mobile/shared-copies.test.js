const path = require('node:path')
const { asked } = require('./shared-copies')

const inCore = path.resolve(__dirname, '../../packages/core/src/usePaged.ts')
const inApp = path.resolve(__dirname, 'src/ui/Button.tsx')

describe('how a file of the packages is read in the app', () => {
  test.each(['react', 'react/jsx-runtime', 'react-native', '@tanstack/react-query', 'zustand', 'zustand/vanilla', 'i18next', 'react-i18next'])(
    'takes %s from the app: one copy of each',
    (name) => expect(asked(inCore, name)).toEqual({ name, fromApp: true }),
  )

  test.each(['react-router', 'reactive', '@noble/curves/ed25519.js', '@pletyvo/e2ee', './views'])('takes %s from where the file is', (name) =>
    expect(asked(inCore, name)).toEqual({ name, fromApp: false }),
  )

  test("reads './x.js' as x.ts, as Node does with the packages' TypeScript", () => {
    expect(asked(inCore, './views.js')).toEqual({ name: './views', fromApp: false })
    expect(asked(inCore, '../stickers.js')).toEqual({ name: '../stickers', fromApp: false })
  })

  test("leaves the app's own files alone", () => {
    expect(asked(inApp, 'react')).toEqual({ name: 'react', fromApp: false })
    expect(asked(inApp, './made.js')).toEqual({ name: './made.js', fromApp: false })
  })
})
