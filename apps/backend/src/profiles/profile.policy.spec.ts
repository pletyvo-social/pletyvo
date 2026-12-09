import type { User } from '../users/user.entity.js';
import { ProfilePolicy } from './profile.policy.js';

const olena = { id: 'u1', actorId: 'a1', actor: { username: 'olena' } } as User;
const ivan = { id: 'u2', actorId: 'a2', actor: { username: 'ivan' } } as User;

describe('ProfilePolicy', () => {
  const policy = new ProfilePolicy();

  it('lets people edit only their own profile', () => {
    expect(policy.edit(olena, 'me')).toBe(true);
    expect(policy.edit(olena, 'Olena')).toBe(true);
    expect(policy.edit(olena, 'ivan')).toBe(false);
    expect(policy.edit(null, 'me')).toBe(false);
  });

  it('shows a signed-in-only profile to signed-in people and its owner', () => {
    const hidden = { actorId: 'a1', profileVisibility: 'signed_in' as const };
    expect(policy.view(null, hidden)).toBe(false);
    expect(policy.view(ivan, hidden)).toBe(true);
    expect(policy.view(olena, hidden)).toBe(true);
    expect(
      policy.view(null, { ...hidden, profileVisibility: 'everyone' }),
    ).toBe(true);
  });
});
