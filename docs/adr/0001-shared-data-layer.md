# 1. TanStack Query, Zustand and shared packages

- Status: accepted
- Date: 30 December 2026
- Change: [#101](https://github.com/pletyvo-social/pletyvo/pull/101)

## Context

A phone app is planned (React Native with Expo), and it should do everything the web app does. Most of the web app's logic was in `apps/frontend/src/lib`: about 11,500 lines, more than half of them free of browser code. Reading the server's data, its cache, the pages of lists and the app's own state ran on hooks and stores we had written ourselves.

Whatever we chose, some things had to stay as they were:

- The app behaves the same, and asks the server for nothing more often than before.
- Nothing is read again by itself.
- What was read for one account or from one server never shows in another.
- Decrypted messages stay in the device's memory.

## Decision

1. In both apps the server's data goes through TanStack Query, and the app's own state is in Zustand.
2. The logic is written once, in the packages `types`, `i18n`, `api-client` and `core`, beside `e2ee`. They hold nothing that only a browser has: each app hands in what its device does.
3. The web app moves first, in a change of its own. The phone app is built on the result.
4. Screens and routing stay with each app: React Router on the web, Expo Router on the phone.

The rules that follow from this are in [What the apps share](../guide/architecture.md#what-the-apps-share).

## Options considered

### The web app's logic

| Option | For | Against |
| --- | --- | --- |
| Share it as it was | The smallest change. Both apps behave alike. | We go on maintaining a cache and paging of our own. |
| TanStack Query and Zustand on the phone only | The web app doesn't change. | Every feature is written twice, and the apps drift apart. |
| **TanStack Query and Zustand in both** | Libraries many people know, and one copy of the logic. | A large change to an app that works. |

We took the third. To keep the web app working, tests first pinned what each hook did and which requests it made, and only then was the hook rewritten.

### Lists

TanStack has `useInfiniteQuery` for lists. We tried it in version 5.109. When one post is deleted and another added while the next page loads, it undoes both, and refreshing four pages takes four requests. So a list is one ordinary query, and we merge its pages ourselves.

### Keeping accounts apart

The account could be part of every key, or each sign-in could have a query client of its own. A key can be forgotten in one place, a separate client can't. So each sign-in has its own client.

## Consequences

- The phone app needs its own screens and the code for its device. Data, live events and encrypted messages come from the packages.
- Two places that show the same thing at the same time share one request.
- Most of what TanStack Query does by itself is switched off, so advice written for its defaults often doesn't fit here.
- Shared code can't use `window` or `localStorage`. Anything new it needs from the device is a function that each app, and the tests, must provide.
- The packages are shared, so both apps have to agree on a version of React. A new major version waits until React Native supports it.
- If `useInfiniteQuery` learns to keep such changes and to refresh only the first page, our own merging can go.
