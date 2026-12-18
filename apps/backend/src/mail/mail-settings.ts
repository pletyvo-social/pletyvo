import { ConfigService } from '@nestjs/config';
import {
  type MailMessage,
  MailError,
  MailTransport,
  type MailTransportResult,
  SmtpTransport,
} from '@nestjs/mail';
import type { Env } from '../config/env.schema.js';

/**
 * Whether this instance can send email (SMTP_HOST is set). Off, mail is
 * neither queued for sending nor sent. Tests replace it:
 * `.overrideProvider(MAIL_SETTINGS).useValue({ enabled: true })`.
 */
export interface MailSettings {
  enabled: boolean;
}

export const MAIL_SETTINGS = Symbol('MAIL_SETTINGS');

export function mailSettingsFrom(
  config: ConfigService<Env, true>,
): MailSettings {
  return { enabled: config.get('SMTP_HOST', { infer: true }) !== undefined };
}

/**
 * Stands in while SMTP is off, so the mail module still starts. Nothing
 * reaches it: the sender doesn't run without MAIL_SETTINGS.enabled.
 */
export class NoMailTransport extends MailTransport {
  send(_message: MailMessage): Promise<MailTransportResult> {
    return Promise.reject(
      new MailError('SMTP is not configured (SMTP_HOST)', { permanent: true }),
    );
  }
}

/**
 * SMTP from SMTP_*: port 465 is TLS from the first byte, any other port
 * upgrades with STARTTLS (required except to localhost, the transport's
 * default). Pooled: a burst of sign-ups reuses connections.
 */
export function mailTransportFrom(
  config: ConfigService<Env, true>,
): MailTransport {
  const host = config.get('SMTP_HOST', { infer: true });
  if (host === undefined) return new NoMailTransport();
  const port = config.get('SMTP_PORT', { infer: true });
  const user = config.get('SMTP_USER', { infer: true });
  const pass = config.get('SMTP_PASSWORD', { infer: true });
  return new SmtpTransport({
    host,
    port,
    secure: port === 465,
    auth: user !== undefined && pass !== undefined ? { user, pass } : undefined,
    pool: true,
  });
}
