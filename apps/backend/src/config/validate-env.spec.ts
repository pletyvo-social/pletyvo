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
};

describe('validateEnv', () => {
  it('treats empty values as unset, so defaults apply', () => {
    expect(validateEnv({ ...valid, PORT: '', DB_SSL: '' })).toMatchObject({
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
    });
  });

  it('accepts a valid set and applies the defaults', () => {
    expect(validateEnv({ ...valid, PORT: '4000' })).toEqual({
      ...valid,
      NODE_ENV: 'development',
      PORT: 4000,
      DB_PORT: 5432,
      DB_SSL: false,
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '7d',
      REFRESH_FAMILY_TTL: '30d',
      MEDIA_DIR: './var/media',
      DEFAULT_LOCALE: 'uk',
      TRUST_PROXY: false,
    });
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

  it('rejects malformed durations and unknown locales', () => {
    expect(() =>
      validateEnv({ ...valid, ACCESS_TOKEN_TTL: '15 minutes' }),
    ).toThrow(/ACCESS_TOKEN_TTL: expected a duration/);
    expect(() => validateEnv({ ...valid, DEFAULT_LOCALE: 'de' })).toThrow(
      /DEFAULT_LOCALE/,
    );
  });
});
