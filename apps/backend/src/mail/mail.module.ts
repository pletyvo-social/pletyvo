import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailModule } from '@nestjs/mail';
import type { Env } from '../config/env.schema.js';
import {
  MAIL_SETTINGS,
  mailSettingsFrom,
  mailTransportFrom,
} from './mail-settings.js';
import { AccountExistsMail } from './account-exists.mail.js';
import { SignupCodeMail } from './signup-code.mail.js';

/**
 * Email over SMTP (SMTP_*), and the mails this app sends. Retries are the
 * queue's (BullMQ, with backoff over minutes), so the mailer tries once.
 */
@Global()
@Module({
  imports: [
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        transport: mailTransportFrom(config),
        // Set whenever SMTP_HOST is: without it nothing is sent, and the
        // mailer would refuse a made-up sender (a one-label domain) at boot.
        from: config.get('SMTP_FROM', { infer: true }),
        retry: false,
      }),
    }),
  ],
  providers: [
    {
      provide: MAIL_SETTINGS,
      inject: [ConfigService],
      useFactory: mailSettingsFrom,
    },
    SignupCodeMail,
    AccountExistsMail,
  ],
  exports: [MAIL_SETTINGS, SignupCodeMail, AccountExistsMail],
})
export class AppMailModule {}
