/** Locales Pletyvo ships catalogs for (`src/i18n/<locale>/*.json`). */
export const LOCALES = ['en', 'uk'] as const;
export type Locale = (typeof LOCALES)[number];
