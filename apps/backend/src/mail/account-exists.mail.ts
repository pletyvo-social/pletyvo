import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { html, type Mailable, type MailRenderContext } from '@nestjs/mail';
import type { Env } from '../config/env.schema.js';
import type { Translations } from '../i18n/translations.js';

type Key = keyof Translations['mail']['accountExists'];

/**
 * Sent instead of a sign-up code when the address already has an account
 * (REQUIRE_EMAIL_CONFIRMATION). Sign-up answers alike either way, so it
 * doesn't tell who has an account here; this tells the owner, and points
 * them to sign-in. No code: that sign-up can't finish.
 */
@Injectable()
export class AccountExistsMail implements Mailable<Record<string, never>> {
  private readonly instanceName: string;
  private readonly loginUrl: string;

  constructor(
    private readonly i18n: I18nService,
    config: ConfigService<Env, true>,
  ) {
    this.instanceName = config.get('INSTANCE_NAME', { infer: true });
    this.loginUrl = `${config.get('FRONTEND_ORIGIN', { infer: true })}/login`;
  }

  render(_data: Record<string, never>, { locale }: MailRenderContext) {
    const t = (key: Key) =>
      this.i18n.t(`mail.accountExists.${key}`, {
        locale,
        args: { instanceName: this.instanceName },
      });
    return {
      subject: t('subject'),
      html: html`<h1>${t('title')}</h1>
        <p>${t('text')}</p>
        <p>${t('forgot')}</p>
        <p><a href="${this.loginUrl}">${t('signIn')}</a></p>
        <p>${t('ignore')}</p>`,
    };
  }
}
