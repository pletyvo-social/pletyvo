import type { Viewer } from '../common/viewer.js';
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

describe('ProfilePolicy, for a person of another server', () => {
  const policy = new ProfilePolicy();
  // Other servers see what an anonymous visitor sees (FederatedActors).
  const remote: Viewer = { id: null, actorId: 'remote' };

  it('shows them a profile open to everyone', () => {
    expect(
      policy.view(remote, { actorId: 'olena', profileVisibility: 'everyone' }),
    ).toBe(true);
  });

  it('hides a profile shown to people signed in here only', () => {
    expect(
      policy.view(remote, { actorId: 'olena', profileVisibility: 'signed_in' }),
    ).toBe(false);
  });
});
