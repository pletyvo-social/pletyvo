import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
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
    // Installable web app: manifest + Workbox service worker generated at build
    // time. The app is served from our own origin; the one third-party service
    // is hCaptcha's widget (hcaptcha.com), and only on instances that turn it on.
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script-defer',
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
      workbox: {
        // App shell: precache the built JS/CSS/fonts/icons; SPA routes fall back to index.html.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        // What the reverse proxy sends to the backend (docs/self-hosting/reverse-proxy.md)
        // must always hit the network: the API, pictures opened in a new tab, and
        // ActivityPub ids someone opens in the browser.
        navigateFallbackDenylist: [
          /^\/(api|media|nodeinfo|users|groups|posts)\//,
          /^\/\.well-known\//,
          /^\/inbox/,
        ],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
})
