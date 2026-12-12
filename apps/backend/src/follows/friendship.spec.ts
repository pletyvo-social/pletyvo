import { friendshipOf } from './follows.service.js';

describe('friendshipOf', () => {
  const accepted = { status: 'accepted' as const };
  const pending = { status: 'pending' as const };

  it.each([
    [null, null, 'none'],
    [accepted, accepted, 'friends'],
    [pending, null, 'requested'],
    [null, pending, 'incoming'],
    // A one-way follow (someone from another server) is no friendship.
    [null, accepted, 'none'],
    [accepted, null, 'none'],
    [accepted, pending, 'incoming'],
  ] as const)('%o and %o: %s', (mine, theirs, expected) => {
    expect(friendshipOf(mine, theirs)).toBe(expected);
  });
});
