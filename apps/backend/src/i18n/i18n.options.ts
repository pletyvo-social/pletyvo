import { ConfigService } from '@nestjs/config';
import {
  AcceptLanguageLocaleResolver,
  type I18nModuleAsyncOptions,
  JsonI18nLoader,
} from '@nestjs/i18n';
import type { Env } from '../config/env.schema.js';
import { LOCALES } from './locales.js';

/**
 * The request locale comes from `Accept-Language`, then DEFAULT_LOCALE.
 * A missing key throws outside production, so tests catch it; in production
 * the default locale's text is served instead.
 */
export const i18nOptions: I18nModuleAsyncOptions = {
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>) => ({
    loader: new JsonI18nLoader({ path: import.meta.dirname }),
    defaultLocale: config.get('DEFAULT_LOCALE', { infer: true }),
    supportedLocales: [...LOCALES],
    resolvers: [new AcceptLanguageLocaleResolver()],
    missingKey:
      config.get('NODE_ENV', { infer: true }) === 'production'
        ? 'fallback'
        : 'throw',
  }),
};
