import { readFileSync } from 'node:fs';
import { parseEnv as parseDotenv } from 'node:util';
import { dbEnvSchema } from './env.schema.js';
import { parseEnv, validateEnv } from './validate-env.js';

const valid = {
  DB_HOST: 'localhost',
  DB_USER: 'pletyvo',
  DB_PASSWORD: 'pletyvo',
  DB_NAME: 'pletyvo',
  INSTANCE_DOMAIN: 'localhost:3000',
  INSTANCE_URL: 'http://localhost:3000',
  INSTANCE_NAME: 'Плетиво (dev)',
  JWT_ACCESS_KEY: 'a'.repeat(32),
  FRONTEND_ORIGIN: 'http://localhost:5173',
  REDIS_URL: 'redis://localhost:6379',
};

describe('validateEnv', () => {
  it('treats empty values as unset, so defaults apply', () => {
    expect(validateEnv({ ...valid, PORT: '', DB_SSL: '' })).toMatchObject({
      STICKER_PACK_MAX_STICKERS: 100,
      PORT: 3000,
      DB_SSL: false,
    });
  });

  it('migrates without the app secrets: dbEnvSchema needs only DB_*', () => {
    const db = parseEnv(dbEnvSchema, {
      DB_HOST: 'db',
      DB_USER: 'u',
      DB_PASSWORD: 'p',
      DB_NAME: 'n',
    });
    expect(db).toEqual({
      NODE_ENV: 'development',
      DB_HOST: 'db',
      DB_PORT: 5432,
      DB_USER: 'u',
      DB_PASSWORD: 'p',
      DB_NAME: 'n',
      DB_SSL: false,
      DB_RUN_MIGRATIONS: true,
    });
  });

  it('accepts a valid set and applies the defaults', () => {
    expect(validateEnv({ ...valid, PORT: '4000' })).toEqual({
      ...valid,
      NODE_ENV: 'development',
      FEDERATION_ALLOW_INSECURE: false,
      STICKER_PACK_MAX_STICKERS: 100,
      PORT: 4000,
      LOG_LEVEL: 'log',
      DB_PORT: 5432,
      DB_SSL: false,
      DB_RUN_MIGRATIONS: true,
      REDIS_PREFIX: 'pletyvo:',
      BACKGROUND_JOBS: true,
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '7d',
      REFRESH_FAMILY_TTL: '30d',
      APP_SIGN_IN_TTL: '90d',
      PUSH_RELAY_URL: 'https://push.pletyvo.social',
      DEFAULT_MESSAGE_RETENTION: 129_600,
      MEDIA_STORAGE: 'local',
      MEDIA_DIR: './var/media',
      VIDEO_MAX_MB: 100,
      VIDEO_MAX_DURATION: '30m',
      MEDIA_WORK_DIR: './var/work',
      LOCAL_UPLOADS_CLEANUP: false,
      S3_REGION: 'us-east-1',
      S3_FORCE_PATH_STYLE: false,
      DEFAULT_LOCALE: 'uk',
      TRUST_PROXY: false,
      ALLOW_NEW_USERS: true,
      REQUIRE_EMAIL_CONFIRMATION: false,
      SMTP_PORT: 587,
    });
  });

  describe('email', () => {
    const smtp = {
      SMTP_HOST: 'smtp.example.org',
      SMTP_FROM: 'Pletyvo <no-reply@example.org>',
    };

    it('needs no SMTP while confirmation is off', () => {
      const env = validateEnv(valid);
      expect(env.REQUIRE_EMAIL_CONFIRMATION).toBe(false);
      expect(env.SMTP_HOST).toBeUndefined();
      expect(env.SMTP_PORT).toBe(587);
    });

    it('refuses REQUIRE_EMAIL_CONFIRMATION=true without SMTP_HOST', () => {
      expect(() =>
        validateEnv({ ...valid, REQUIRE_EMAIL_CONFIRMATION: 'true' }),
      ).toThrow(/SMTP_HOST: is required with REQUIRE_EMAIL_CONFIRMATION/);
      expect(
        validateEnv({ ...valid, ...smtp, REQUIRE_EMAIL_CONFIRMATION: 'true' }),
      ).toMatchObject({ REQUIRE_EMAIL_CONFIRMATION: true, ...smtp });
    });

    it('refuses an SMTP_FROM the mailer would refuse at startup, naming it', () => {
      for (const from of [
        'Плетиво (dev) <no-reply@localhost>',
        'Doe, Jane <jane@example.org>',
        'no-reply@example.org, other@example.org',
        'Pletyvo',
        'no-reply',
        'Pletyvo <no-reply>',
      ])
        expect(() =>
          validateEnv({ ...valid, ...smtp, SMTP_FROM: from }),
        ).toThrow(/SMTP_FROM: .*double quotes/);
      for (const from of [
        '"Плетиво (dev)" <no-reply@localhost>',
        'Плетиво <no-reply@localhost>',
        '<no-reply@localhost>',
        'no-reply@localhost',
      ])
        expect(
          validateEnv({ ...valid, ...smtp, SMTP_FROM: from }),
        ).toMatchObject({ SMTP_FROM: from });
    });

    it('takes the settings in .env.example, which CI starts the tests with', () => {
      const example = parseDotenv(readFileSync('.env.example', 'utf8'));
      // The one secret, left empty there: CI sets it.
      const env = { ...example, JWT_ACCESS_KEY: valid.JWT_ACCESS_KEY };
      expect(() => validateEnv(env)).not.toThrow();
    });

    it('refuses SMTP_HOST without SMTP_FROM', () => {
      expect(() =>
        validateEnv({ ...valid, SMTP_HOST: 'smtp.example.org' }),
      ).toThrow(/SMTP_FROM: is required with SMTP_HOST/);
    });

    it('takes SMTP_USER and SMTP_PASSWORD only as a pair', () => {
      expect(() => validateEnv({ ...valid, ...smtp, SMTP_USER: 'u' })).toThrow(
        /SMTP_PASSWORD: is required with SMTP_USER/,
      );
      expect(() =>
        validateEnv({ ...valid, ...smtp, SMTP_PASSWORD: 'p' }),
      ).toThrow(/SMTP_USER: is required with SMTP_PASSWORD/);
      expect(
        validateEnv({
          ...valid,
          ...smtp,
          SMTP_PORT: '465',
          SMTP_USER: 'u',
          SMTP_PASSWORD: 'p',
        }),
      ).toMatchObject({ SMTP_PORT: 465, SMTP_USER: 'u', SMTP_PASSWORD: 'p' });
    });
  });

  it('reads DEFAULT_MESSAGE_RETENTION in minutes, 0 for off', () => {
    expect(
      validateEnv({ ...valid, DEFAULT_MESSAGE_RETENTION: '0' }),
    ).toMatchObject({ DEFAULT_MESSAGE_RETENTION: 0 });
    expect(
      validateEnv({ ...valid, DEFAULT_MESSAGE_RETENTION: '7d' }),
    ).toMatchObject({ DEFAULT_MESSAGE_RETENTION: 10_080 });
  });

  it('refuses a DEFAULT_MESSAGE_RETENTION under 10 minutes', () => {
    expect(() =>
      validateEnv({ ...valid, DEFAULT_MESSAGE_RETENTION: '3m' }),
    ).toThrow(/DEFAULT_MESSAGE_RETENTION/);
  });

  it('fails without DB_PASSWORD', () => {
    const { DB_PASSWORD: _, ...env } = valid;
    expect(() => validateEnv(env)).toThrow(/DB_PASSWORD: is required/);
  });

  it('treats an empty value as missing', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_KEY: '' })).toThrow(
      /JWT_ACCESS_KEY: is required/,
    );
  });

  it('lists every problem at once', () => {
    expect(() => validateEnv({})).toThrow(
      /DB_HOST[\s\S]*INSTANCE_DOMAIN[\s\S]*JWT_ACCESS_KEY[\s\S]*FRONTEND_ORIGIN/,
    );
  });

  it('rejects an access key shorter than 32 bytes', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_KEY: 'short' })).toThrow(
      /JWT_ACCESS_KEY: must be at least 32 bytes/,
    );
  });

  it('rejects a DB_PORT that is not a port number', () => {
    expect(() => validateEnv({ ...valid, DB_PORT: 'postgres' })).toThrow(
      /DB_PORT/,
    );
    expect(() => validateEnv({ ...valid, DB_PORT: '70000' })).toThrow(
      /DB_PORT/,
    );
  });

  it('reads DB_SSL as a boolean, off unless set', () => {
    expect(validateEnv(valid)).toMatchObject({ DB_PORT: 5432, DB_SSL: false });
    expect(validateEnv({ ...valid, DB_SSL: 'true' }).DB_SSL).toBe(true);
    expect(() => validateEnv({ ...valid, DB_SSL: 'maybe' })).toThrow(/DB_SSL/);
    expect(
      validateEnv({ ...valid, DB_RUN_MIGRATIONS: 'false' }).DB_RUN_MIGRATIONS,
    ).toBe(false);
  });

  it('rejects an INSTANCE_URL whose host differs from INSTANCE_DOMAIN', () => {
    expect(() =>
      validateEnv({ ...valid, INSTANCE_URL: 'http://example.org' }),
    ).toThrow(
      /INSTANCE_URL: host "example.org" must match INSTANCE_DOMAIN "localhost:3000"/,
    );
  });

  it('rejects URLs with a path or trailing slash', () => {
    expect(() =>
      validateEnv({ ...valid, FRONTEND_ORIGIN: 'http://localhost:5173/' }),
    ).toThrow(/FRONTEND_ORIGIN: expected an origin/);
  });

  it('reports a malformed address as a configuration error', () => {
    expect(() =>
      validateEnv({
        ...valid,
        INSTANCE_URL: 'not a url',
        FRONTEND_ORIGIN: 'also not',
      }),
    ).toThrow(
      /Invalid environment configuration[\s\S]*INSTANCE_URL: [\s\S]*FRONTEND_ORIGIN: /,
    );
  });

  it('trusts no proxy unless told, and then a count or a list, never everyone', () => {
    expect(validateEnv(valid).TRUST_PROXY).toBe(false);
    expect(validateEnv({ ...valid, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(
      validateEnv({ ...valid, TRUST_PROXY: 'loopback, 10.0.0.0/8, ::1' })
        .TRUST_PROXY,
    ).toEqual(['loopback', '10.0.0.0/8', '::1']);
    for (const TRUST_PROXY of ['true', '0', 'proxy.example', '10.0.0.0/33'])
      expect(() => validateEnv({ ...valid, TRUST_PROXY })).toThrow(
        /TRUST_PROXY/,
      );
  });

  it('requires https in production', () => {
    expect(() => validateEnv({ ...valid, NODE_ENV: 'production' })).toThrow(
      /INSTANCE_URL: must use https in production/,
    );
    expect(
      validateEnv({
        ...valid,
        NODE_ENV: 'production',
        INSTANCE_DOMAIN: 'pletyvo.example',
        INSTANCE_URL: 'https://pletyvo.example',
      }).NODE_ENV,
    ).toBe('production');
  });

  it('lets new people sign up unless ALLOW_NEW_USERS is false', () => {
    expect(validateEnv(valid).ALLOW_NEW_USERS).toBe(true);
    expect(
      validateEnv({ ...valid, ALLOW_NEW_USERS: 'false' }).ALLOW_NEW_USERS,
    ).toBe(false);
    expect(() => validateEnv({ ...valid, ALLOW_NEW_USERS: 'maybe' })).toThrow(
      /ALLOW_NEW_USERS/,
    );
  });

  it("logs from LOG_LEVEL, `log` unless set, and only Nest's levels", () => {
    expect(validateEnv(valid).LOG_LEVEL).toBe('log');
    expect(validateEnv({ ...valid, LOG_LEVEL: '' }).LOG_LEVEL).toBe('log');
    expect(validateEnv({ ...valid, LOG_LEVEL: 'warn' }).LOG_LEVEL).toBe('warn');
    expect(() => validateEnv({ ...valid, LOG_LEVEL: 'info' })).toThrow(
      /LOG_LEVEL/,
    );
  });

  it('runs the background jobs unless BACKGROUND_JOBS is false', () => {
    expect(validateEnv(valid).BACKGROUND_JOBS).toBe(true);
    expect(validateEnv({ ...valid, BACKGROUND_JOBS: '' }).BACKGROUND_JOBS).toBe(
      true,
    );
    expect(
      validateEnv({ ...valid, BACKGROUND_JOBS: 'false' }).BACKGROUND_JOBS,
    ).toBe(false);
    expect(() => validateEnv({ ...valid, BACKGROUND_JOBS: 'maybe' })).toThrow(
      /BACKGROUND_JOBS/,
    );
  });

  it('leaves hCaptcha off unless both its keys are set', () => {
    const off = validateEnv(valid);
    expect(off.HCAPTCHA_SITE_KEY).toBeUndefined();
    expect(off.HCAPTCHA_SECRET).toBeUndefined();
    expect(
      validateEnv({
        ...valid,
        HCAPTCHA_SITE_KEY: '10000000-ffff-ffff-ffff-000000000001',
        HCAPTCHA_SECRET: '0x0000000000000000000000000000000000000000',
      }),
    ).toMatchObject({
      HCAPTCHA_SITE_KEY: '10000000-ffff-ffff-ffff-000000000001',
      HCAPTCHA_SECRET: '0x0000000000000000000000000000000000000000',
    });
  });

  // A throwaway pair, made for these tests only.
  const vapid = {
    VAPID_PUBLIC_KEY:
      'BPFUBKQ0H9-ph7CxLe2K0hLna9i9CkJzzvOL1G0tGK_24oDp_3PuFnX3aNo5RgdePLDhb3_e-vc9kSL2FDcFO_8',
    VAPID_PRIVATE_KEY: 'ZPVAiWnyjKnU90wkuw6QAWiEJP965LmZmP-AZOvFbeA',
  };

  it('leaves Web Push off unless both VAPID keys are set, the subject optional over https', () => {
    const off = validateEnv(valid);
    expect(off.VAPID_PUBLIC_KEY).toBeUndefined();
    expect(off.VAPID_PRIVATE_KEY).toBeUndefined();
    const on = validateEnv({
      ...valid,
      ...vapid,
      INSTANCE_DOMAIN: 'example.org',
      INSTANCE_URL: 'https://example.org',
    });
    expect(on).toMatchObject(vapid);
    expect(on.VAPID_SUBJECT).toBeUndefined();
    expect(
      validateEnv({
        ...valid,
        ...vapid,
        VAPID_SUBJECT: 'mailto:admin@example.org',
      }).VAPID_SUBJECT,
    ).toBe('mailto:admin@example.org');
  });

  it('refuses one VAPID key without the other, malformed keys, or another subject', () => {
    expect(() =>
      validateEnv({ ...valid, VAPID_PUBLIC_KEY: vapid.VAPID_PUBLIC_KEY }),
    ).toThrow(/VAPID_PRIVATE_KEY: is required with VAPID_PUBLIC_KEY/);
    expect(() =>
      validateEnv({ ...valid, VAPID_PRIVATE_KEY: vapid.VAPID_PRIVATE_KEY }),
    ).toThrow(/VAPID_PUBLIC_KEY: is required with VAPID_PRIVATE_KEY/);
    expect(() =>
      validateEnv({ ...valid, ...vapid, VAPID_PUBLIC_KEY: 'not-a-key' }),
    ).toThrow(/VAPID_PUBLIC_KEY/);
    expect(() =>
      validateEnv({ ...valid, ...vapid, VAPID_PRIVATE_KEY: 'a+b/c=' }),
    ).toThrow(/VAPID_PRIVATE_KEY/);
    expect(() =>
      validateEnv({ ...valid, ...vapid, VAPID_SUBJECT: 'ftp://example.org' }),
    ).toThrow(/VAPID_SUBJECT/);
    // web-push refuses an http subject: every push would fail.
    expect(() =>
      validateEnv({ ...valid, ...vapid, VAPID_SUBJECT: 'http://example.org' }),
    ).toThrow(/VAPID_SUBJECT/);
  });

  it('needs a VAPID subject when INSTANCE_URL is http', () => {
    expect(() => validateEnv({ ...valid, ...vapid })).toThrow(
      /VAPID_SUBJECT: is required with the VAPID keys while INSTANCE_URL is not https/,
    );
  });

  it('takes another push relay, https in production', () => {
    const relay = 'https://push.example.org:8443';
    expect(validateEnv({ ...valid, PUSH_RELAY_URL: relay })).toMatchObject({
      PUSH_RELAY_URL: relay,
    });
    for (const malformed of [`${relay}/`, `${relay}/p`, 'push.example.org'])
      expect(() =>
        validateEnv({ ...valid, PUSH_RELAY_URL: malformed }),
      ).toThrow(/PUSH_RELAY_URL/);

    const local = { PUSH_RELAY_URL: 'http://localhost:8080' };
    expect(validateEnv({ ...valid, ...local })).toMatchObject(local);
    expect(() =>
      validateEnv({
        ...valid,
        ...local,
        NODE_ENV: 'production',
        INSTANCE_URL: 'https://example.org',
        INSTANCE_DOMAIN: 'example.org',
      }),
    ).toThrow(/PUSH_RELAY_URL: must use https in production/);
  });

  it('refuses one hCaptcha key without the other, or a malformed site key', () => {
    expect(() =>
      validateEnv({
        ...valid,
        HCAPTCHA_SITE_KEY: '10000000-ffff-ffff-ffff-000000000001',
      }),
    ).toThrow(/HCAPTCHA_SECRET: is required with HCAPTCHA_SITE_KEY/);
    expect(() => validateEnv({ ...valid, HCAPTCHA_SECRET: 'secret' })).toThrow(
      /HCAPTCHA_SITE_KEY: is required with HCAPTCHA_SECRET/,
    );
    expect(() =>
      validateEnv({
        ...valid,
        HCAPTCHA_SITE_KEY: 'site-key',
        HCAPTCHA_SECRET: 'secret',
      }),
    ).toThrow(/HCAPTCHA_SITE_KEY/);
  });

  it('rejects malformed durations and unknown locales', () => {
    expect(() =>
      validateEnv({ ...valid, ACCESS_TOKEN_TTL: '15 minutes' }),
    ).toThrow(/ACCESS_TOKEN_TTL: expected a duration/);
    expect(() => validateEnv({ ...valid, DEFAULT_LOCALE: 'de' })).toThrow(
      /DEFAULT_LOCALE/,
    );
  });
  it('needs a bucket and a key pair for S3 storage', () => {
    expect(() => validateEnv({ ...valid, MEDIA_STORAGE: 's3' })).toThrow(
      /S3_BUCKET: is required with MEDIA_STORAGE=s3[\s\S]*S3_ACCESS_KEY_ID[\s\S]*S3_SECRET_ACCESS_KEY/,
    );
    expect(
      validateEnv({
        ...valid,
        MEDIA_STORAGE: 's3',
        S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
        S3_REGION: 'auto',
        S3_BUCKET: 'media',
        S3_ACCESS_KEY_ID: 'id',
        S3_SECRET_ACCESS_KEY: 'secret',
      }),
    ).toMatchObject({ MEDIA_STORAGE: 's3', S3_REGION: 'auto' });
    expect(() => validateEnv({ ...valid, MEDIA_STORAGE: 'ftp' })).toThrow(
      /MEDIA_STORAGE/,
    );
    expect(() => validateEnv({ ...valid, S3_REGION: 'EU Central' })).toThrow(
      /S3_REGION/,
    );
  });

  it('takes an S3 key prefix as a folder', () => {
    expect(validateEnv({ ...valid, S3_PREFIX: 'pletyvo' }).S3_PREFIX).toBe(
      'pletyvo/',
    );
    expect(
      validateEnv({ ...valid, S3_PREFIX: 'sites/pletyvo/' }).S3_PREFIX,
    ).toBe('sites/pletyvo/');
    for (const prefix of ['/pletyvo', 'a//b', '../up', 'a b']) {
      expect(() => validateEnv({ ...valid, S3_PREFIX: prefix })).toThrow(
        /S3_PREFIX/,
      );
    }
  });

  it('takes a public media URL without its trailing slash, https in production', () => {
    expect(
      validateEnv({ ...valid, MEDIA_PUBLIC_URL: 'http://cdn.example/media/' })
        .MEDIA_PUBLIC_URL,
    ).toBe('http://cdn.example/media');
    expect(() =>
      validateEnv({ ...valid, MEDIA_PUBLIC_URL: 'https://cdn.example/?x=1' }),
    ).toThrow(/MEDIA_PUBLIC_URL/);
    expect(() =>
      validateEnv({
        ...valid,
        NODE_ENV: 'production',
        INSTANCE_DOMAIN: 'pletyvo.example',
        INSTANCE_URL: 'https://pletyvo.example',
        MEDIA_PUBLIC_URL: 'http://media.pletyvo.example',
      }),
    ).toThrow(/MEDIA_PUBLIC_URL: must use https in production/);
  });

  it('keeps the development federation switch off unless asked, and never in production', () => {
    expect(validateEnv(valid).FEDERATION_ALLOW_INSECURE).toBe(false);
    expect(
      validateEnv({ ...valid, FEDERATION_ALLOW_INSECURE: 'true' })
        .FEDERATION_ALLOW_INSECURE,
    ).toBe(true);
    expect(() =>
      validateEnv({
        ...valid,
        NODE_ENV: 'production',
        INSTANCE_DOMAIN: 'pletyvo.example',
        INSTANCE_URL: 'https://pletyvo.example',
        FEDERATION_ALLOW_INSECURE: 'true',
      }),
    ).toThrow(/FEDERATION_ALLOW_INSECURE: must be false in production/);
  });
});
