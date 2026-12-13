import {
  isPushServiceEndpoint,
  pushOutcome,
  topicOf,
} from './web-push.service.js';

describe('isPushServiceEndpoint', () => {
  it("takes the browsers' push services, over https", () => {
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
      'https://web.push.apple.com/QGuQyavXut',
      'https://wns2-par02p.notify.windows.com/w/?token=AwYAAAB',
    ]) {
      expect(isPushServiceEndpoint(endpoint), endpoint).toBe(true);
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
      expect(isPushServiceEndpoint(endpoint), endpoint).toBe(false);
    }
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
