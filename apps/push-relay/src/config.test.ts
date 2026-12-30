import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { configFrom } from './config.ts';

const pem = (namedCurve = 'P-256') =>
  generateKeyPairSync('ec', { namedCurve })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString();

const relayKey = randomBytes(32);
const settings = {
  PUBLIC_URL: 'https://push.example.org',
  RELAY_KEY: relayKey.toString('base64'),
  APNS_KEY: pem(),
  APNS_KEY_ID: 'ABC123DEFG',
  APNS_TEAM_ID: 'DEF123GHIJ',
};

/** What starting with `changes` says. */
function refusal(changes: Record<string, string | undefined>): string {
  try {
    configFrom({ ...settings, ...changes });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it started');
}

describe('configFrom', () => {
  it('takes the settings, with defaults for the rest', () => {
    const config = configFrom({ ...settings, HOME: '/root' });
    expect(config).toMatchObject({
      PUBLIC_URL: 'https://push.example.org',
      PORT: 8080,
      RELAY_KEY: relayKey,
      APNS_KEY_ID: 'ABC123DEFG',
      APNS_TEAM_ID: 'DEF123GHIJ',
      APNS_TOPIC: 'social.pletyvo.app',
    });
    expect(config.APNS_URL).toBeUndefined();
    expect(config).not.toHaveProperty('HOME');
    expect(config.APNS_KEY.export({ format: 'pem', type: 'pkcs8' })).toBe(
      settings.APNS_KEY,
    );
  });

  it('takes others in their place, and an empty one as not set', () => {
    const others = {
      PORT: '9000',
      APNS_TOPIC: 'org.example.app',
      APNS_URL: 'https://localhost:2197',
    };
    expect(configFrom({ ...settings, ...others })).toMatchObject({
      ...others,
      PORT: 9000,
    });
    expect(
      configFrom({ ...settings, PORT: '', APNS_TOPIC: '', APNS_URL: '' }),
    ).toMatchObject({ PORT: 8080, APNS_TOPIC: 'social.pletyvo.app' });
  });

  it("takes Apple's key on one line, as an .env file has it", () => {
    const oneLine = settings.APNS_KEY.replaceAll('\n', '\\n');
    expect(
      configFrom({ ...settings, APNS_KEY: oneLine }).APNS_KEY.export({
        format: 'pem',
        type: 'pkcs8',
      }),
    ).toBe(settings.APNS_KEY);
  });

  it('names every setting that is missing, at once', () => {
    let message = '';
    try {
      configFrom({ RELAY_KEY: '' });
    } catch (error) {
      message = (error as Error).message;
    }
    for (const name of Object.keys(settings))
      expect(message).toContain(`${name}: is required`);
    expect(message).not.toContain('PORT');
    expect(message).not.toContain('APNS_TOPIC');
    expect(message).not.toContain('APNS_URL');
  });

  it('names a setting it can’t use, and never prints its value', () => {
    const malformed: [string, string][] = [
      ['PUBLIC_URL', 'relay.test'],
      ['PUBLIC_URL', 'https://relay.test/'],
      ['PUBLIC_URL', 'https://relay.test/push'],
      ['PUBLIC_URL', 'ftp://relay.test'],
      ['PORT', '70000'],
      ['PORT', 'eighty'],
      ['RELAY_KEY', randomBytes(31).toString('base64')],
      ['RELAY_KEY', randomBytes(33).toString('base64')],
      ['RELAY_KEY', randomBytes(32).toString('hex')],
      ['APNS_KEY', 'AuthKey_ABC123DEFG.p8'],
      ['APNS_KEY', settings.APNS_KEY.slice(0, 80)],
      ['APNS_KEY', pem('P-384')],
      ['APNS_KEY_ID', 'ABC123DEF'],
      ['APNS_TEAM_ID', 'def123ghij'],
      ['APNS_URL', 'localhost:2197'],
    ];
    for (const [name, value] of malformed) {
      const message = refusal({ [name]: value });
      expect(message, `${name}=${value}`).toContain(`  ${name}: `);
      expect(message).not.toContain(value);
      expect(message.split('\n')).toHaveLength(2);
    }
  });
});
