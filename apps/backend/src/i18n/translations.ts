import type errors from './en/errors.json';
import type federation from './en/federation.json';
import type mail from './en/mail.json';
import type notifications from './en/notifications.json';
import type validation from './en/validation.json';

/**
 * The catalog shape, taken from the English catalog. Registering it makes
 * `I18nService.t()` and `t()` accept only existing keys. Add each new
 * namespace (`src/i18n/en/<ns>.json`) here.
 */
export interface Translations {
  errors: typeof errors;
  federation: typeof federation;
  mail: typeof mail;
  notifications: typeof notifications;
  validation: typeof validation;
}

declare module '@nestjs/i18n' {
  interface I18nTypes {
    translations: Translations;
  }
}
