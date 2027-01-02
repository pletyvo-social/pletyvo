# Pletyvo for iPhone and Android

React Native with Expo and TypeScript. The app has its own screens and the code for the phone; the logic it shares with the web app is in `packages/` ([What the apps share](../../docs/guide/architecture.md#what-the-apps-share)). Why it is built this way: [record 4](../../docs/adr/0004-phone-app-stack.md).

## What you need

Beside Node.js and pnpm ([`.nvmrc`](../../.nvmrc)):

- **iPhone:** a Mac with Xcode 27 and [CocoaPods](https://cocoapods.org). If `xcode-select -p` doesn't name Xcode, set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.
- **Android:** JDK 17 and Google's Android tools, with `ANDROID_HOME` naming their folder: platform 37, build tools 37.0.0, NDK 28.2.13676358, CMake 3.22.1, platform tools and an emulator.

No Expo account and no Firebase project are needed. Every script here sets `EXPO_NO_TELEMETRY=1`.

## Running it

```sh
pnpm --filter mobile ios        # builds the app and opens it in the simulator
pnpm --filter mobile android    # the same in the emulator
pnpm --filter mobile start      # later: only the JavaScript, for an app that is installed
```

The first build takes about 10 minutes. Expo makes the native projects, `ios/` and `android/`, from `app.config.ts`. They aren't in the repository, and changes made in them by hand are lost: delete them after a change in `app.config.ts`, `modules/`, `targets/` or the native libraries, and the next build makes them again.

These builds may talk to a server on this computer over `http`, because the scripts set `PLETYVO_PLAIN_HTTP=1`. A build without it takes `https` only, and that is the one to give to people.

## Structure

- `src/app/`: the routes of Expo Router and nothing else. Each file shows one screen, under the web app's path. The folder with five names in its own (`(feed,friends,groups,messages,me)`) is there once for each tab: every tab is a stack that any page can open in. A page whose name another one begins with is the `index` of a folder (`me/index`, for `messages` stands beside it): the router would open pages in a wrong tab otherwise, and `src/shell/pages.test.tsx` checks that none does.
- `src/shell/`: what stands around the pages: who is signed in, the tabs, the bars, the account menu. Links to a page go through `open()`.
- `src/screens/`: the pages themselves, with their tests.
- `src/device/`: what the phone does for the shared packages: storage, secrets, files, encryption. What is kept where, and what never is: [record 5](../../docs/adr/0005-what-the-phone-keeps.md).
- `src/theme/`: the colour scheme on the screen (the schemes are in `packages/core`), and the sizes.
- `src/ui/`: the parts that screens are made of: buttons, fields, rows, sheets, questions.
- `src/test/`: a phone, servers and a way to start the whole app, all in memory, for the tests that run on a computer.
- `device-tests/`: tests that run inside the app on a phone.
- `assets/`: icons. The PNGs are made from the SVGs beside them: `rsvg-convert -w 1024 -h 1024 icon.svg -o icon.png`. Those of the tabs are made from the icons that both apps share: `node scripts/tab-icons.mjs`.

`shared-copies.js` makes the packages use the app's copies of React, TanStack Query, Zustand and i18next, in Metro as in Jest. Two copies of React in one app break its hooks.

`emoji-lists.js` writes the lists of the emoji picker to `build/emoji/` when Metro or Jest starts: one for each language, made by the same code as the web app's.

## Tests

```sh
pnpm --filter mobile test               # Jest, *.test.ts beside the code
pnpm --filter mobile typecheck
pnpm --filter mobile lint
pnpm --filter mobile test:device ios    # or android: on the simulator or emulator that is running
```

The last one builds the app with tests in place of its screens and prints their results. They are those of `packages/e2ee`, and `device-tests/device.test.ts`, which tries the phone's storage, files, uploads and live stream against a small server on this computer. Hermes, the JavaScript engine on phones, isn't the one that Node and browsers have, and Jest only plays a phone, so passing on a computer says little about a real one. Run it after a change in `packages/e2ee`, in `src/device/`, or to a new version of Expo.

To look at every part of `src/ui` at once, in each colour scheme and at any text size, put them on the phone in place of the app:

```sh
pnpm --filter mobile test:device ios parts    # or android
```

## Rules

- Colours come from the scheme (`themed`), sizes from `src/theme/sizes.ts`. Everything has to hold at the largest text size of the phone, and everything one can press needs a name for a screen reader.
- The app turns with the phone. Lines stay short and clear of the camera when the content of a page takes its sides from `useSides()`, as `Screen` and `PostList` do. Look at a new page once with the phone on its side.
- What scrolls a page is `Screen` or `PageScroll`, around a list too (`renderScrollComponent`). They make the room for the bars of the system themselves: a plain `ScrollView` would end behind the tabs of an iPhone.
- A part is as large as it looks. What a finger needs beyond that, up to 44 points or Android's 48, is `hitSlop` (`useLow`, `useBeside`), so small buttons stand as close as on the web. No part reaches over another with a negative margin: Android's screen reader would read them in a wrong order.
- A field that has the cursor as soon as it comes gets `autoFocus` of `TextField` or `WriteField`. React Native's own comes too early for an Android, which then opens no keyboard and lets the page jump.
- When what one has pressed goes away, or brings something new, say where a screen reader goes on (`useLead`). By itself it would begin at the top of the page again. Go through a new page once with TalkBack.
- A page stays where it is while others are over it. `Screen` reads it again when someone comes back to it or pulls it down: give it `refreshOrThrow()` of what the page shows, and it says so when a pull fails.
- Where a system has its own way, use it: its sheets, questions, switches, calendar and keyboard. A file for one system is named `*.android.tsx` or `*.ios.tsx`, with a file for the other beside it.
- Nothing in the app reports to anyone. `parts.test.ts` fails when a library for statistics, crash reports or updates over the air gets in, also as a part of another.
- New libraries come with `pnpm exec expo install <name>`, which picks the version that fits this Expo.
- What the system asks the person ("Pletyvo would like to use the camera") is in `locales/`, in both languages.
