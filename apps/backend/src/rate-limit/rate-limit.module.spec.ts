import { trackerOf } from './rate-limit.module.js';

describe('trackerOf', () => {
  it('counts a signed-in user by id, wherever they connect from', () => {
    expect(trackerOf({ user: { id: 'u1' }, ip: '203.0.113.7' })).toBe(
      'user:u1',
    );
  });

  it('counts an IPv6 client by its /64, so new addresses get no new budget', () => {
    expect(trackerOf({ ip: '2001:db8:1:2::1' })).toBe(
      trackerOf({ ip: '2001:db8:1:2:abcd::2' }),
    );
    expect(trackerOf({ ip: '2001:db8:1:2::1' })).not.toBe(
      trackerOf({ ip: '2001:db8:1:3::1' }),
    );
  });

  it('counts an IPv4 client by its address, mapped or not', () => {
    expect(trackerOf({ ip: '::ffff:203.0.113.7' })).toBe('ip:203.0.113.7');
    expect(trackerOf({ ip: '203.0.113.7' })).toBe('ip:203.0.113.7');
  });
});
