import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import {
  isPushServiceEndpoint,
  pushOutcome,
  topicOf,
  WebPushService,
} from './web-push.service.js';

const RELAY = 'https://push.pletyvo.social';

describe('isPushServiceEndpoint', () => {
  it("takes the browsers' push services, over https", () => {
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
      'https://web.push.apple.com/QGuQyavXut',
      'https://wns2-par02p.notify.windows.com/w/?token=AwYAAAB',
    ]) {
      expect(isPushServiceEndpoint(endpoint, RELAY), endpoint).toBe(true);
    }
  });

  it('refuses any other address: the server would post to it', () => {
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://localhost/push',
      'https://127.0.0.1/push',
      'https://evilfcm.googleapis.com.example.org/push',
      'https://notgoogleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'not a url',
    ]) {
      expect(isPushServiceEndpoint(endpoint, RELAY), endpoint).toBe(false);
    }
  });

  it("takes the relay's address, and only that one", () => {
    const address = `${RELAY}/p/abc`;
    expect(isPushServiceEndpoint(address, RELAY)).toBe(true);
    for (const endpoint of [
      'https://push.pletyvo.social.example.org/p/abc',
      'http://push.pletyvo.social/p/abc',
      'https://a.push.pletyvo.social/p/abc',
      'https://push.pletyvo.social:8443/p/abc',
      'https://push.pletyvo.social@example.org/p/abc',
    ]) {
      expect(isPushServiceEndpoint(endpoint, RELAY), endpoint).toBe(false);
    }

    const own = 'https://push.example.org:8443';
    expect(isPushServiceEndpoint(`${own}/p/abc`, own)).toBe(true);
    expect(isPushServiceEndpoint('https://push.example.org/p/abc', own)).toBe(
      false,
    );
    expect(isPushServiceEndpoint(address, own)).toBe(false);
  });
});

describe('WebPushService', () => {
  it('posts to the relay of PUSH_RELAY_URL', () => {
    const settings: Partial<Env> = {
      PUSH_RELAY_URL: 'https://push.example.org',
    };
    const webPush = new WebPushService(null, { anyEndpoint: false }, {
      get: (key: keyof Env) => settings[key],
    } as unknown as ConfigService<Env, true>);
    const accepts = (endpoint: string) => webPush.acceptsEndpoint(endpoint);
    expect(accepts('https://push.example.org/p/abc')).toBe(true);
    expect(accepts(`${RELAY}/p/abc`)).toBe(false);
    expect(accepts('https://web.push.apple.com/QGuQyavXut')).toBe(true);
  });
});

describe('pushOutcome', () => {
  it('drops a subscription the push service no longer knows', () => {
    expect(pushOutcome(404)).toBe('gone');
    expect(pushOutcome(410)).toBe('gone');
  });

  it('tries again later when the service is busy or down', () => {
    expect(pushOutcome(429)).toBe('retry');
    expect(pushOutcome(500)).toBe('retry');
    expect(pushOutcome(503)).toBe('retry');
  });

  it('counts other refusals as failures, without trying again', () => {
    expect(pushOutcome(400)).toBe('failed');
    expect(pushOutcome(413)).toBe('failed');
    expect(pushOutcome(201)).toBe('sent');
  });
});

describe('topicOf', () => {
  it('makes a Topic header of at most 32 URL-safe characters, the same for the same group', () => {
    const topic = topicOf('like:01a269bd-64c5-7460-a9ef-c35d762210bf');
    expect(topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(topicOf('like:01a269bd-64c5-7460-a9ef-c35d762210bf')).toBe(topic);
    expect(topicOf('like:01a269bd-64c5-7460-a9ef-c35d762210c0')).not.toBe(
      topic,
    );
  });
});
