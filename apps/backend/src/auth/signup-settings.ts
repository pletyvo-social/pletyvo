import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

/**
 * Whether sign-up waits for a code emailed to the new address
 * (REQUIRE_EMAIL_CONFIRMATION). Tests replace it:
 * `.overrideProvider(SIGNUP_SETTINGS).useValue({ emailConfirmation: true })`.
 */
export interface SignupSettings {
  emailConfirmation: boolean;
}

export const SIGNUP_SETTINGS = Symbol('SIGNUP_SETTINGS');

export function signupSettingsFrom(
  config: ConfigService<Env, true>,
): SignupSettings {
  return {
    emailConfirmation: config.get('REQUIRE_EMAIL_CONFIRMATION', {
      infer: true,
    }),
  };
}
