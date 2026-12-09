import type errors from './en/errors.json';

/**
 * The catalog shape, taken from the English catalog. Registering it makes
 * `I18nService.t()` and `t()` accept only existing keys. Add each new
 * namespace (`src/i18n/en/<ns>.json`) here.
 */
export interface Translations {
  errors: typeof errors;
}

declare module '@nestjs/i18n' {
  interface I18nTypes {
    translations: Translations;
  }
}
