# Pletyvo frontend

React + TypeScript + Vite. Run with `pnpm dev`, build with `pnpm build`.

## Structure

- `src/app/` — app shell: header, side menu (desktop), bottom menu (below 900px).
- `src/pages/` — feed, profile with wall, group (with persona switch), groups, settings.
- `src/components/` — shared UI: `Card`, `Button`, `Avatar`, `PostCard`, `Composer`, …
- `src/mocks/data.ts` — mock data until the backend exists.
- `src/theme/` — colour themes.
- `src/i18n/` — translations (`uk`, `en`).

## Themes

All colours are CSS custom properties (`--color-*`, see `src/theme/tokens.css`).
Components never use raw hex values. A theme is a set of values for those
properties (`src/theme/themes.ts`); `applyTheme()` sets them on `<html>`.
The default palette is «Затишок». A user-defined palette later only needs a
new `Theme` object.

## i18n

`i18next` + `react-i18next`. Strings live in `src/i18n/locales/{uk,en}.json`;
keys are typed from `uk.json`. Plurals use i18next suffixes (`_one`, `_few`,
`_many`, `_other` for Ukrainian). The language is detected from the browser
and saved in `localStorage` (`pletyvo.lang`). Dates use `Intl`.

User content (names, posts) is never translated.

## Fonts and privacy

Fonts are bundled from npm (`@fontsource-variable/inter`, `@fontsource/comfortaa`),
not loaded from Google Fonts. No analytics or third-party requests.
The Cyrillic wordmark is a vector (`src/assets/brand/wordmark.svg`); for other
languages the Latin name is set in Comfortaa.
