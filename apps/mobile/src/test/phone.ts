import type { BottomSheetProps } from '@expo/ui/community/bottom-sheet'
import type { HcaptchaProps } from '@hcaptcha/react-native-hcaptcha/Hcaptcha'
import type { SecureStoreOptions } from 'expo-secure-store'
import { Alert, type AlertButton, Dimensions, Linking } from 'react-native'
import type { IKeyboardState } from 'react-native-keyboard-controller'

/*
 * A phone for the tests. What the app keeps in it is in memory, and its
 * files are in a folder of their own on this computer. Jest loads this
 * before each file of tests. `jest.resetModules()` starts the app anew: what
 * the phone kept stays.
 */

const mockSecrets = new Map<string, string>()
const mockSettings = new Map<string, string>()
/** How each secret was asked for. */
const mockAsked: (SecureStoreOptions | undefined)[] = []
const mockState = { locked: false, full: false, languages: ['uk'], keyboard: 0, top: 0, splash: true }
/** Told when the keyboard opens or closes. */
const mockWatching = new Set<() => void>()
/** The sheets on the screen, the top one last. */
const mockSheets: { back: () => void }[] = []
/** What each captcha on the screen was asked for. */
const mockCaptchas = new Set<HcaptchaProps>()
/** The caches of pictures that were emptied. */
const mockCleared: string[] = []
/** The iPhone's questions without an answer yet. */
const questions: { title: string; body: string; buttons: AlertButton[] }[] = []
/** The addresses that went to the browser. */
const opened: string[] = []

jest.mock('expo-secure-store', () => {
  const answer = async <T>(options: SecureStoreOptions | undefined, work: () => T) => {
    mockAsked.push(options)
    if (mockState.locked) throw new Error('User interaction is not allowed.')
    return work()
  }
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'only here, after the first unlock',
    getItemAsync: (key: string, options?: SecureStoreOptions) => answer(options, () => mockSecrets.get(key) ?? null),
    setItemAsync: (key: string, value: string, options?: SecureStoreOptions) =>
      answer(options, () => void mockSecrets.set(key, value)),
    deleteItemAsync: (key: string, options?: SecureStoreOptions) => answer(options, () => void mockSecrets.delete(key)),
  }
})

jest.mock('expo-sqlite/kv-store', () => ({
  Storage: {
    getItemSync: (key: string) => mockSettings.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      if (mockState.full) throw new Error('database or disk is full')
      mockSettings.set(key, value)
    },
    removeItemSync: (key: string) => mockSettings.delete(key),
  },
}))

jest.mock('expo-file-system', () => {
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs')
  const path = jest.requireActual<typeof import('node:path')>('node:path')
  const os = jest.requireActual<typeof import('node:os')>('node:os')

  class Entry {
    readonly path: string
    constructor(...parts: (string | Entry)[]) {
      this.path = path.join(...parts.map((part) => (typeof part === 'string' ? part.replace(/^file:\/\//, '') : part.path)))
    }
    get uri() {
      return `file://${this.path}`
    }
    get exists() {
      return fs.existsSync(this.path)
    }
    delete() {
      fs.rmSync(this.path, { recursive: true })
    }
  }
  class Directory extends Entry {
    create() {
      fs.mkdirSync(this.path, { recursive: true })
    }
  }
  class File extends Entry {
    writeSync(content: string | Uint8Array) {
      fs.writeFileSync(this.path, content)
    }
    async write(content: string | Uint8Array) {
      await Promise.resolve()
      this.writeSync(content)
    }
    async bytes() {
      return new Uint8Array(fs.readFileSync(this.path))
    }
  }
  return { Directory, File, Paths: { cache: new Directory(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-'))) } }
})

jest.mock('expo-localization', () => ({
  getLocales: () => mockState.languages.map((languageCode) => ({ languageCode, languageTag: languageCode })),
}))

// The system's sheet: what is in it is on the screen while it is open. It says that it closed once it is gone.
jest.mock('@expo/ui/community/bottom-sheet', () => {
  const { createElement, useEffect, useEffectEvent, useImperativeHandle, useState } = jest.requireActual<typeof import('react')>('react')
  const { View } = jest.requireActual<typeof import('react-native')>('react-native')

  function BottomSheetModal({ ref, onDismiss, enablePanDownToClose, children }: BottomSheetProps) {
    const [open, setOpen] = useState(false)
    const [gone, setGone] = useState(0)
    const dismiss = () => {
      setOpen(false)
      setGone((times) => times + 1)
    }
    useImperativeHandle(ref, () => ({ present: () => setOpen(true), dismiss }) as never)
    useEffect(() => {
      if (!open) return
      const sheet = { back: () => enablePanDownToClose && dismiss() }
      mockSheets.push(sheet)
      return () => void mockSheets.splice(mockSheets.indexOf(sheet), 1)
    }, [open, enablePanDownToClose])
    const isGone = useEffectEvent(() => onDismiss?.())
    useEffect(() => {
      if (gone > 0) isGone()
    }, [gone])
    return open ? createElement(View, { testID: 'open sheet' }, children) : null
  }
  return { BottomSheetModal }
})

jest.mock('react-native-keyboard-controller', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react')
  const watch = (tell: () => void) => {
    mockWatching.add(tell)
    return () => mockWatching.delete(tell)
  }
  return {
    ...jest.requireActual('react-native-keyboard-controller/jest'),
    useKeyboardState: <T>(pick: (state: Pick<IKeyboardState, 'height' | 'isVisible'>) => T) => {
      const height = useSyncExternalStore(watch, () => mockState.keyboard)
      return pick({ height, isVisible: height > 0 })
    },
  }
})

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: mockState.top, bottom: 0, left: 0, right: 0 }),
}))

// A page of hCaptcha's in a web view. It gives a token, or says what came of it.
jest.mock('@hcaptcha/react-native-hcaptcha/Hcaptcha', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react')
  function Hcaptcha(props: HcaptchaProps) {
    useEffect(() => {
      mockCaptchas.add(props)
      return () => void mockCaptchas.delete(props)
    })
    return null
  }
  return { __esModule: true, default: Hcaptcha }
})

jest.mock('expo-image', () => {
  const real = jest.requireActual<typeof import('expo-image')>('expo-image')
  Object.assign(real.Image, {
    clearMemoryCache: async () => mockCleared.push('memory') > 0,
    clearDiskCache: async () => mockCleared.push('disk') > 0,
  })
  return real
})

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: async () => true,
  setOptions: () => undefined,
  hide: () => {
    mockState.splash = false
  },
}))

Alert.alert = (title, body, buttons) => void questions.push({ title: title ?? '', body: body ?? '', buttons: buttons ?? [] })
Linking.openURL = async (address) => void opened.push(address)

// Jest leaves the app's settings empty where they are made by a program.
jest.mock('expo-constants', () => {
  const { default: constants } = jest.requireActual<typeof import('expo-constants')>('expo-constants')
  const { default: config } = jest.requireActual<typeof import('../../app.config')>('../../app.config')
  return { __esModule: true, default: Object.create(constants, { expoConfig: { value: config() } }) }
})

/** Does what the phone does outside of React, and waits for what comes of it on the screen. */
const tell = (happens: () => void) =>
  // Not loaded with the phone: most tests need none of it.
  (require('@testing-library/react-native') as typeof import('@testing-library/react-native')).act(async () => happens())

export const phone = {
  secrets: mockSecrets,
  settings: mockSettings,
  asked: mockAsked,
  /** Secrets can't be read or written: before the first unlock after the phone started. */
  lock(locked: boolean) {
    mockState.locked = locked
  },
  /** Settings can't be written. */
  fill(full: boolean) {
    mockState.full = full
  },
  /** The languages set in the phone, the first one first. */
  speaks(...languages: string[]) {
    mockState.languages = languages
  },
  /** Android's back button, or a swipe down: for the top sheet. */
  back() {
    mockSheets.at(-1)?.back()
  },
  /** The size of its screen, of the system's bar at its top, and of the text that is set in it. */
  window({ top = mockState.top, ...size }: { height?: number; width?: number; fontScale?: number; top?: number }) {
    mockState.top = top
    const window = { ...Dimensions.get('window'), ...size }
    Dimensions.set({ window, screen: window })
  },
  /** The keyboard opens this tall, or closes. */
  keyboard(height: number) {
    mockState.keyboard = height
    for (const tell of mockWatching) tell()
  },
  /** How many sheets are open. */
  sheets: () => mockSheets.length,
  /** What the iPhone asks at the moment. */
  question: () => questions[0] && { title: questions[0].title, body: questions[0].body },
  /** Presses this button of the question. */
  answer(button: string) {
    const [asked] = questions
    const pressed = asked?.buttons.find(({ text }) => text === button)
    if (!pressed) throw new Error(`No question has the button ${button}`)
    questions.shift()
    return tell(() => pressed.onPress?.())
  },
  captcha: {
    /** What the captcha on the screen was asked for; null while there is none. */
    asked: () => [...mockCaptchas].at(-1) ?? null,
    /** What the captcha's page says: a token, or the name of what happened. */
    say(data: string) {
      const asked = [...mockCaptchas].at(-1)
      if (!asked) throw new Error('No captcha is on the screen')
      const success = !['cancel', 'challenge-closed', 'expired', 'error'].includes(data)
      return tell(() => asked.onMessage({ nativeEvent: { data }, success } as Parameters<HcaptchaProps['onMessage']>[0]))
    },
  },
  /** Whether the picture that the system shows at the app's start is still over everything. */
  splash: () => mockState.splash,
  /** The caches of pictures that were emptied. */
  cleared: () => [...mockCleared],
  /** The addresses that went to the browser. */
  opened: () => [...opened],
  /** As it comes from the shop. */
  reset() {
    mockSecrets.clear()
    mockSettings.clear()
    for (const list of [mockAsked, mockCleared, questions, opened]) list.length = 0
    mockState.locked = false
    mockState.full = false
    mockState.languages = ['uk']
    mockState.splash = true
  },
}
