import { validateEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://pletyvo:pletyvo@localhost:5432/pletyvo',
  INSTANCE_DOMAIN: 'localhost:3000',
  INSTANCE_URL: 'http://localhost:3000',
  INSTANCE_NAME: 'Плетиво (dev)',
  JWT_ACCESS_KEY: 'a'.repeat(32),
  FRONTEND_ORIGIN: 'http://localhost:5173',
};

describe('validateEnv', () => {
  it('accepts a valid set and applies the defaults', () => {
    expect(validateEnv({ ...valid, PORT: '4000' })).toEqual({
      ...valid,
      NODE_ENV: 'development',
      PORT: 4000,
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '7d',
      REFRESH_FAMILY_TTL: '30d',
      MEDIA_DIR: './var/media',
      DEFAULT_LOCALE: 'uk',
    });
  });

  it('fails without DATABASE_URL', () => {
    const { DATABASE_URL: _, ...env } = valid;
    expect(() => validateEnv(env)).toThrow(/DATABASE_URL: is required/);
  });

  it('treats an empty value as missing', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_KEY: '' })).toThrow(
      /JWT_ACCESS_KEY: is required/,
    );
  });

  it('lists every problem at once', () => {
    expect(() => validateEnv({})).toThrow(
      /DATABASE_URL[\s\S]*INSTANCE_DOMAIN[\s\S]*JWT_ACCESS_KEY[\s\S]*FRONTEND_ORIGIN/,
    );
  });

  it('rejects an access key shorter than 32 bytes', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_KEY: 'short' })).toThrow(
      /JWT_ACCESS_KEY: must be at least 32 bytes/,
    );
  });

  it('rejects a database URL that is not Postgres', () => {
    expect(() =>
      validateEnv({ ...valid, DATABASE_URL: 'mysql://localhost/x' }),
    ).toThrow(/DATABASE_URL/);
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

  it('rejects malformed durations and unknown locales', () => {
    expect(() =>
      validateEnv({ ...valid, ACCESS_TOKEN_TTL: '15 minutes' }),
    ).toThrow(/ACCESS_TOKEN_TTL: expected a duration/);
    expect(() => validateEnv({ ...valid, DEFAULT_LOCALE: 'de' })).toThrow(
      /DEFAULT_LOCALE/,
    );
  });
});
