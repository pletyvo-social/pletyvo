import { ConfigModule } from '@nestjs/config';
import { I18nModule, JsonI18nLoader } from '@nestjs/i18n';
import { InMemoryMailTransport, Mailer, MailModule } from '@nestjs/mail';
import { Test, type TestingModule } from '@nestjs/testing';
import { join } from 'node:path';
import { LOCALES } from '../i18n/locales.js';
import { SignupCodeMail } from './signup-code.mail.js';

describe('SignupCodeMail', () => {
  const mailbox = new InMemoryMailTransport();
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [() => ({ INSTANCE_NAME: 'Плетиво' })],
        }),
        I18nModule.forRoot({
          loader: new JsonI18nLoader({
            path: join(import.meta.dirname, '../i18n'),
          }),
          defaultLocale: 'uk',
          supportedLocales: [...LOCALES],
          missingKey: 'throw',
        }),
        MailModule.forRoot({
          transport: mailbox,
          from: 'Плетиво <no-reply@example.org>',
          retry: false,
        }),
      ],
      providers: [SignupCodeMail],
    }).compile();
  });

  afterAll(() => moduleRef.close());
  beforeEach(() => mailbox.clear());

  const send = (locale: string) =>
    moduleRef.get(Mailer).send(SignupCodeMail, {
      to: 'ada@example.org',
      data: { code: '004213' },
      locale,
    });

  it.each([
    ['en', /^004213 is your sign-up code for Плетиво$/, '10 minutes'],
    ['uk', /^004213 — ваш код для реєстрації на Плетиво$/, '10 хвилин'],
  ])(
    'puts the code first in the %s subject, and in the body',
    async (locale, subject, expires) => {
      await send(locale);
      const mail = mailbox.assertSent({ to: 'ada@example.org' });
      expect(mail.subject).toMatch(subject);
      expect(mail.html).toContain('004213');
      expect(mail.html).toContain(expires);
      expect(mail.text).toContain('004213');
    },
  );
});
