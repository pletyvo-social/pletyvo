import type { ExpoConfig } from 'expo/config'
import { AndroidConfig, withAndroidStyles } from 'expo/config-plugins'
import en from './locales/en.json'
import uk from './locales/uk.json'
import { version } from './package.json'

const GROUND = '#EFE9E1'
const GROUND_DARK = '#1E1915'
/** What Android itself draws over the app's text, seen well on the light schemes and on the dark. */
const ACCENT = '#A8693A'

/** Selected text: Android's own colour for it is a green. */
const withAccent = (config: ExpoConfig) =>
  withAndroidStyles(config, (made) => {
    const parent = AndroidConfig.Styles.getAppThemeGroup()
    const colors = { colorAccent: ACCENT, 'android:textColorHighlight': ACCENT.replace('#', '#66') }
    for (const [name, value] of Object.entries(colors)) {
      made.modResults = AndroidConfig.Styles.assignStylesValue(made.modResults, { add: true, parent, name, value })
    }
    return made
  })

/*
 * What Expo makes the iPhone and Android projects from (`ios/` and
 * `android/`, never edited by hand or committed).
 */
export default (): ExpoConfig => {
  /**
   * Builds to try the app with a server on this computer may talk to it
   * without https. A build for people is made without this, and can't.
   */
  const plainHttp = process.env.PLETYVO_PLAIN_HTTP === '1'

  return withAccent({
    name: 'Pletyvo',
    slug: 'pletyvo',
    version,
    scheme: 'pletyvo',
    platforms: ['ios', 'android'],
    // It turns with the phone, as the web app does.
    orientation: 'default',
    userInterfaceStyle: 'automatic',
    backgroundColor: GROUND,
    // Behind its name in Android's list of open apps.
    primaryColor: '#D9C9B3',
    icon: './assets/icon.png',
    locales: { en, uk },
    // New code comes from the App Store and Google Play only.
    updates: { enabled: false },
    extra: { plainHttp },
    ios: {
      bundleIdentifier: 'social.pletyvo.app',
      supportsTablet: false,
      // No `usesNonExemptEncryption`: the app has encryption of its own, and
      // what that means for export is for its publisher to answer to Apple.
      infoPlist: {
        CFBundleDevelopmentRegion: 'en',
        CFBundleAllowMixedLocalizations: true,
        ...en.ios,
        NSAppTransportSecurity: {
          NSAllowsArbitraryLoads: false,
          ...(plainHttp && {
            NSAllowsLocalNetworking: true,
            NSExceptionDomains: { localhost: { NSIncludesSubdomains: true, NSExceptionAllowsInsecureHTTPLoads: true } },
          }),
        },
      },
      entitlements: {
        // Shared with the extension that decrypts a push (targets/push).
        'com.apple.security.application-groups': ['group.social.pletyvo.app'],
      },
      privacyManifests: {
        NSPrivacyTracking: false,
        NSPrivacyTrackingDomains: [],
        NSPrivacyCollectedDataTypes: [],
      },
    },
    android: {
      package: 'social.pletyvo.app',
      allowBackup: false,
      adaptiveIcon: { foregroundImage: './assets/icon-front.png', monochromeImage: './assets/icon-front.png', backgroundColor: '#D9C9B3' },
      permissions: ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.POST_NOTIFICATIONS'],
      // What libraries would add. The system's own picker shows photos, so the app needs no access to them.
      blockedPermissions: [
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_MEDIA_AUDIO',
        'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
        'android.permission.ACCESS_MEDIA_LOCATION',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.READ_PHONE_STATE',
        'android.permission.SYSTEM_ALERT_WINDOW',
        'com.google.android.gms.permission.AD_ID',
      ],
    },
    plugins: [
      'expo-router',
      'expo-localization',
      'expo-sqlite',
      'expo-video',
      ['expo-secure-store', { configureAndroidBackup: false, faceIDPermission: false }],
      [
        'expo-image-picker',
        {
          photosPermission: en.ios.NSPhotoLibraryUsageDescription,
          cameraPermission: en.ios.NSCameraUsageDescription,
          microphonePermission: en.ios.NSMicrophoneUsageDescription,
        },
      ],
      [
        'expo-splash-screen',
        {
          image: './assets/splash.png',
          imageWidth: 150,
          backgroundColor: GROUND,
          dark: { image: './assets/splash.png', backgroundColor: GROUND_DARK },
        },
      ],
      ['expo-build-properties', { ios: { deploymentTarget: '16.4' }, android: { usesCleartextTraffic: plainHttp } }],
      '@bacons/apple-targets',
    ],
    experiments: { typedRoutes: true },
  })
}
