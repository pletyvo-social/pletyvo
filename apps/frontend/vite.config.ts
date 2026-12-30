import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import apiClient from '../../packages/api-client/package.json' with { type: 'json' }
import core from '../../packages/core/package.json' with { type: 'json' }
import { emojiData } from './emoji-data.ts'

// https://vite.dev/config/
export default defineConfig({
  // Two dev servers started from this folder (docs/guide/federation-dev.md)
  // each need their own dependency cache, or they overwrite each other's.
  cacheDir: process.env.PLETYVO_VITE_CACHE_DIR ?? 'node_modules/.vite',
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
    // Out of the page until Shift+Alt+D: in a browser it doesn't know yet, its
    // "Unauthorized" button lies over the app.
    embeddedVisibility: 'passive',
  },
  // What the shared packages take from the app is the app's own copy, whatever
  // version their tests are installed with: a second React breaks every hook of
  // theirs, and a second i18next knows no texts.
  resolve: { dedupe: Object.keys({ ...apiClient.peerDependencies, ...core.peerDependencies }) },
  // In development the backend runs beside Vite: /api goes to it, so the app
  // and the API share an origin (the refresh cookie, the Origin check), as
  // behind the production reverse proxy.
  server: {
    proxy: {
      '/api': process.env.PLETYVO_API_URL ?? 'http://localhost:3000',
    },
  },
  plugins: [
    react(),
    // The emoji picker's lists, cut down to what it uses (emoji-data.ts).
    emojiData(),
    // Installable web app: manifest + service worker (src/sw.ts, with Workbox's
    // precache manifest injected at build time). The app is served from our own
    // origin; the third parties are hCaptcha's widget (hcaptcha.com), and the
    // browser's own push service for notifications, each only on instances that
    // turn it on.
    VitePWA({
      registerType: 'autoUpdate',
      // Registered by src/lib/appUpdate.ts, which also picks the moment an
      // open tab moves to a new version: the plugin's register module
      // (virtual:pwa-register) reloads the moment a new worker takes over.
      injectRegister: false,
      // Our own service worker (src/sw.ts): Workbox's precaching, plus Web Push.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'Pletyvo',
        short_name: 'Pletyvo',
        description: 'A cosy, federated social network. No ads, no algorithms.',
        lang: 'en',
        start_url: '/feed',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        theme_color: '#D9C9B3',
        background_color: '#EFE9E1',
        categories: ['social'],
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
        shortcuts: [
          { name: 'Feed', url: '/feed', icons: [{ src: '/pwa-192.png', sizes: '192x192' }] },
          { name: 'Groups', url: '/groups', icons: [{ src: '/pwa-192.png', sizes: '192x192' }] },
          { name: 'Messages', url: '/messages', icons: [{ src: '/pwa-192.png', sizes: '192x192' }] },
        ],
      },
      injectManifest: {
        // App shell: precache the built JS/CSS/fonts/icons. Routing lives in src/sw.ts.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // The HEIC decoder (src/lib/heicDecoder.ts): megabytes, and few need it.
        // The video converter (src/lib/messages/videoConvert.ts): only for who sends a video.
        globIgnores: ['**/heic-to*.js', '**/videoConvert*.js'],
      },
    }),
  ],
})
