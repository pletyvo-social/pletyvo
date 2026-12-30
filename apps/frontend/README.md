# Pletyvo frontend

React + TypeScript + Vite. Run with `pnpm dev`, build with `pnpm build`. `pnpm test` runs
the unit tests beside the code (`*.test.ts`, Vitest in jsdom).

## Structure

- `src/app/` — app shell: header, side menu (desktop), bottom menu (below 900px).
- `src/pages/` — feed, profile with wall, photos and albums, group (posting as yourself, a group profile or the group), group profiles and their pages, groups, settings.
- `src/components/` — shared UI: `Card`, `Button`, `Avatar`, `PostCard`, `Composer`, …
  - A person, group or persona the server sent is drawn with `ActorAvatar`, so each is drawn the same everywhere (a group square, a persona in its accent with a dashed ring, a banned person as the banned picture). Plain `Avatar` is for what isn't such an actor: the user's own profile, a draft, a page's header.
- `src/lib/heic.ts` — HEIC photos become JPEGs on the device before they are previewed or sent: by the browser where it can (Safari), else by `heic-to` (libheif in WebAssembly), loaded from our server the first time it is needed.
- `src/lib/e2ee/` — where the browser keeps the root secret of encrypted messages (IndexedDB).
- `src/lib/messages/` — files of encrypted messages in the browser: encrypting them in a worker, converting videos, recording and playing them; also Markdown. `src/pages/messages/` has the screens.
- `src/platform.ts` — hands the shared packages what they need of the browser (`src/browser.ts`).
- `src/theme/` — colour themes.
- `src/i18n/` — finds the person's language and starts i18next; the words are in `packages/i18n`.

## Shared packages

The app's logic is in `packages/`: requests and the session in `api-client`,
the server's data, the app's own state and encrypted messages in `core`, the
words in `i18n`, the API's types in `types`. What each holds, and the rules for
reading data from the server, are in
[What the apps share](../../docs/guide/architecture.md#what-the-apps-share).
What needs a page, a canvas or a service worker stays in `src/lib/` here.

The app is built from their source, and `vite.config.ts` gives them its own
copy of React, TanStack Query, Zustand and i18next.

## Styles

CSS Modules beside the component: `Name.module.scss` or `Name.module.css`. Vite
compiles SCSS with `sass-embedded`, kept at 1.x: Vite 8 doesn't accept Sass 2.
Anything a theme changes stays a CSS custom property (below): Sass variables
are gone after the build, so they can't follow the chosen scheme.

## Themes

All colours are CSS custom properties (`--color-*`, see `src/theme/tokens.css`).
Components never use raw hex values. A colour scheme is a set of values for
those properties (`packages/core/src/themes.ts`, shared with the phone app);
`applyTheme()` sets them on `<html>`.
Each scheme has a type: `light`, `dark` or `universal` (fits both). The type
sets the browser's `color-scheme` (a universal one follows the device) and
groups the schemes in Settings. Schemes: «Затишок» (light, the default) and
«Жарина» (dark).

The choice is kept on the account (`colorScheme` in
`/api/v1/profiles/me/settings`), so every device shows the same one: the app
reads it on start and when the person comes back to the tab
(`packages/core/src/accountColorScheme.ts`). The device also keeps the last scheme
shown, and an inline script in `index.html` paints it before the app loads.
A new scheme needs a `Theme` object there and its id in the backend's
`COLOR_SCHEMES` and `users_color_scheme_check`, through a migration.

## i18n

`i18next` + `react-i18next`. Strings live in the workspace package `@pletyvo/i18n`
(`packages/i18n/src/locales/{uk,en}.json`); keys are typed from `uk.json`. Plurals use i18next suffixes (`_one`, `_few`,
`_many`, `_other` for Ukrainian). The language is detected from the browser
and saved in `localStorage` (`pletyvo.lang`). Dates use `Intl`.

User content (names, posts) is never translated.

## Installable web app (PWA)

`vite-plugin-pwa` generates the web app manifest and a Workbox service worker
at build time (`vite.config.ts`). The app opens standalone from the home
screen, and the app shell (JS, CSS, fonts, icons) is precached so it starts
offline. Future `/api`, `/.well-known`, `/nodeinfo` and `/inbox` requests
always go to the network. The service worker is only active in production
builds: test with `pnpm build && pnpm preview`.

Icons in `public/`: `pwa-192.png`, `pwa-512.png` (rounded), `maskable-512.png`
(full-bleed, symbol inside the safe zone), `apple-touch-icon.png` (180px, iOS),
`favicon.svg`. They are rendered from `src/assets/brand/icon.svg`.

## Docker image

`Dockerfile` builds the app and serves `dist/` with nginx (`nginx.conf`) on
port 8080, as an unprivileged user. Build from the repository root:

```bash
docker build -f apps/frontend/Dockerfile -t pletyvo-frontend .
```

Hashed files in `/assets/` are cached for a year; `index.html`, `sw.js` and
the manifest are revalidated on every load, so updates reach installed apps.
Unknown paths load `index.html` (client-side routes), except under `/assets/`,
which answers 404. See `docs/self-hosting/` for the reverse proxy in front.

## Fonts and privacy

Fonts are bundled from npm (`@fontsource-variable/inter`, `@fontsource/comfortaa`),
not loaded from Google Fonts. No analytics or third-party requests.
The Cyrillic wordmark is a vector (`src/assets/brand/wordmark.svg`); for other
languages the Latin name is set in Comfortaa.
