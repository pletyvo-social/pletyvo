import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { html, type Mailable, type MailRenderContext } from '@nestjs/mail';
import type { Env } from '../config/env.schema.js';
import type { Translations } from '../i18n/translations.js';

type Key = keyof Translations['mail']['signupCode'];

export interface SignupCode {
  /** Six digits, as the person types them. */
  code: string;
}

/**
 * The code that finishes a sign-up. The code leads the subject, so mail
 * apps and phones that fill in one-time codes from incoming mail find it.
 * Texts in `mail.json`; the plain-text part is derived from the HTML.
 */
@Injectable()
export class SignupCodeMail implements Mailable<SignupCode> {
  private readonly instanceName: string;

  constructor(
    private readonly i18n: I18nService,
    config: ConfigService<Env, true>,
  ) {
    this.instanceName = config.get('INSTANCE_NAME', { infer: true });
  }

  render({ code }: SignupCode, { locale }: MailRenderContext) {
    // Sent from a worker, outside the person's request: the locale is the
    // sign-up's, always passed explicitly.
    const t = (key: Key) =>
      this.i18n.t(`mail.signupCode.${key}`, {
        locale,
        args: { code, instanceName: this.instanceName },
      });
    return {
      subject: t('subject'),
      html: html`<h1>${t('title')}</h1>
        <p>${t('intro')}</p>
        <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px">
          ${code}
        </p>
        <p>${t('expires')}</p>
        <p>${t('ignore')}</p>`,
    };
  }
}
