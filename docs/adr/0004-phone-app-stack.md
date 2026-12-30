# 4. React Native with Expo for the phone app

- Status: accepted
- Date: 30 December 2026

## Context

The app for iPhone and Android should do everything the web app does. Its logic is already in packages that both apps share ([record 1](0001-shared-data-layer.md)), written in TypeScript, the encryption of private messages among it.

These things weighed the most:

- The encryption runs as it is, and we can prove that it works on a phone.
- The app reports to nobody. Nobody but the stores can change its code.
- Builds depend on no paid service and no account besides those of the stores.
- Few people work on Pletyvo, so there should be little native code to keep up.

Before deciding we built a throwaway app with every library we meant to use, and ran the tests of the encryption in it on an iPhone simulator. The app itself has since run them on both systems, with the same result: all pass but three, about one rule for emoji.

## Decision

1. The app is `apps/mobile`: React Native with Expo and TypeScript. It has native screens of its own, and Expo Router with the web app's paths.
2. Expo makes the native projects (`ios/`, `android/`) from `app.config.ts`. They are never edited by hand or committed. Our own native code is in `modules/` and `targets/`.
3. The iPhone libraries come through CocoaPods.
4. There is one copy of React, TanStack Query, Zustand and i18next in the app. The packages use the app's.
5. The app's tests run in Jest. The packages keep Vitest, and the tests of the encryption also run inside the app, on a phone.
6. New code reaches phones only through the App Store and Google Play. There is no Expo account, no build service and no telemetry, and a test fails when a library that reports gets in.

## Options considered

### What the app is made with

| Option | For | Against |
| --- | --- | --- |
| The web app in a WebView | One set of screens. | Long chats, the keyboard and gestures feel like a page. The keys of messages would lie in a page's storage, which the system may clear. The camera, videos and notifications need native code anyway. |
| Swift and Kotlin | The best fit to each system. | Everything twice, the encryption too, and a third time for the web. |
| Flutter | The same drawing on both systems. | It is Dart, so the packages would have to be written again. |
| React Native without Expo | One layer less. | We would keep two native projects by hand and change them with each new version. |
| **React Native with Expo** | The packages run as they are. The native projects are made from one file. | Libraries have to fit each new Expo. The JavaScript engine, Hermes, lacks a few things that browsers have. |

### iPhone libraries

New Expo projects use Apple's Swift packages. The camera, the WebView and a library under the camera don't come as Swift packages yet, so we stay with CocoaPods, which React Native still supports. Its public registry takes no new versions since December 2026, so this is for a time.

### Tests

React Native's own test tools work with Jest alone, so the app has Jest and the rest of the repository Vitest. Neither runs Hermes. That is why the encryption's tests also run in the app itself.

### Updates over the air

Expo can replace the JavaScript of an installed app within minutes, without a store. It would bring fixes sooner. But whoever controls the update server could then change the code that reads private messages, for everyone or for one person, and nobody would see it. So we don't use it.

## Consequences

- The iPhone app can be built only on a Mac. A first build takes about 10 minutes, a change in JavaScript a few seconds.
- React, React Native and Expo move to new versions together, and the shared packages with them.
- Hermes runs without a compiler on the phone, so signatures are slow: about 40 ms to make one or to check one. Code that checks many does it in small steps.
- Hermes doesn't know the exact rule for emoji in regular expressions. Two kinds of false emoji pass as reactions there, and devices with the exact rule drop them.
- `Intl` has gaps in Hermes. FormatJS fills them for each language of the app.
- When the camera and the WebView come as Swift packages, CocoaPods can go.
- A fix for everyone takes as long as the stores' review.
