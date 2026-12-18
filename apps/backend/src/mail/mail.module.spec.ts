import { ConfigModule } from '@nestjs/config';
import { I18nModule, JsonI18nLoader } from '@nestjs/i18n';
import { Test } from '@nestjs/testing';
import { join } from 'node:path';
import { LOCALES } from '../i18n/locales.js';
import { AppMailModule } from './mail.module.js';

describe('AppMailModule', () => {
  it('starts without SMTP on a one-label domain, which no sender could use', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [
            () => ({
              INSTANCE_DOMAIN: 'backend:3000',
              INSTANCE_NAME: 'Плетиво',
              FRONTEND_ORIGIN: 'http://backend:5173',
              SMTP_PORT: 587,
            }),
          ],
        }),
        I18nModule.forRoot({
          loader: new JsonI18nLoader({
            path: join(import.meta.dirname, '../i18n'),
          }),
          defaultLocale: 'uk',
          supportedLocales: [...LOCALES],
        }),
        AppMailModule,
      ],
    }).compile();
    await moduleRef.close();
  });
});
