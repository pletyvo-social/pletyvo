import config from './app.config'
import en from './locales/en.json'
import uk from './locales/uk.json'

const made = (env: Record<string, string> = {}) => {
  const before = process.env
  process.env = { ...before, ...env }
  try {
    return config()
  } finally {
    process.env = before
  }
}

/** What the system shows a question for. Everything else an Android library asks for is granted without one. */
const ASKED = ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.POST_NOTIFICATIONS']

describe('what the app asks for', () => {
  test('says why, in both languages', () => {
    const reasons = Object.entries(made().ios?.infoPlist ?? {}).filter(([key]) => key.endsWith('UsageDescription'))
    expect(reasons.map(([key]) => key).sort()).toEqual([
      'NSCameraUsageDescription',
      'NSMicrophoneUsageDescription',
      // Without a question of its own, "Save Image" in the system's sheet asks to see all photos.
      'NSPhotoLibraryAddUsageDescription',
      'NSPhotoLibraryUsageDescription',
    ])
    for (const [key, reason] of reasons) {
      expect(en.ios[key as keyof typeof en.ios]).toBe(reason)
      expect(uk.ios[key as keyof typeof uk.ios]).toMatch(/[а-яіїєґ]{3}/)
    }
    expect(Object.keys(uk.ios)).toEqual(Object.keys(en.ios))
    expect(made().locales).toEqual({ en, uk })
  })

  test('asks for the camera, the microphone and notifications on Android, and refuses what libraries add', () => {
    expect(made().android?.permissions?.toSorted()).toEqual(ASKED.toSorted())
    expect(made().android?.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.SYSTEM_ALERT_WINDOW',
      ]),
    )
  })
})

test('the app turns with the phone, as the web app does', () => {
  expect(made().orientation).toBe('default')
})

test("Android's own marks are in the app's brown, not in its green: the handles of selected text, the app in the list of open ones", async () => {
  const mod = (made() as { mods?: { android?: { styles?: (given: object) => Promise<{ modResults: { resources: { style: object[] } } }> } } }).mods?.android?.styles
  const theme = { $: { name: 'AppTheme', parent: 'Theme.AppCompat.DayNight.NoActionBar' }, item: [] }
  const { modResults } = await mod!({ ...made(), modRequest: {}, modResults: { resources: { style: [theme] } } })
  expect(modResults.resources.style).toEqual([
    expect.objectContaining({
      item: [
        { $: { name: 'colorAccent' }, _: '#A8693A' },
        { $: { name: 'android:textColorHighlight' }, _: '#66A8693A' },
      ],
    }),
  ])
  expect(made().primaryColor).toBe('#D9C9B3')
})

describe('what leaves the phone', () => {
  const plainHttp = (env?: Record<string, string>) => {
    const { ios, plugins, extra } = made(env)
    const properties = plugins?.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties')?.[1]
    return {
      iPhone: ios?.infoPlist?.NSAppTransportSecurity,
      android: (properties as { android: object } | undefined)?.android,
      asks: extra?.plainHttp,
    }
  }

  test('goes over https only, but for builds made to try the app with a local server', () => {
    expect(plainHttp()).toEqual({
      iPhone: { NSAllowsArbitraryLoads: false },
      android: { usesCleartextTraffic: false },
      asks: false,
    })
    expect(plainHttp({ PLETYVO_PLAIN_HTTP: '1' })).toEqual({
      iPhone: {
        NSAllowsArbitraryLoads: false,
        NSAllowsLocalNetworking: true,
        // Two servers on one computer have names of their own, as in `a.localhost`.
        NSExceptionDomains: { localhost: { NSIncludesSubdomains: true, NSExceptionAllowsInsecureHTTPLoads: true } },
      },
      android: { usesCleartextTraffic: true },
      asks: true,
    })
  })

  test('nothing goes into a backup on Android, and the app tracks nobody', () => {
    expect(made().android?.allowBackup).toBe(false)
    expect(made().ios?.privacyManifests?.NSPrivacyTracking).toBe(false)
    expect(made().ios?.privacyManifests?.NSPrivacyTrackingDomains).toEqual([])
  })

  test('new code comes from the stores only', () => {
    expect(made().updates).toEqual({ enabled: false })
  })
})
