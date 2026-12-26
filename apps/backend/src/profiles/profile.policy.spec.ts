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

describe('ProfilePolicy, for a profile only friends see', () => {
  const policy = new ProfilePolicy();
  const profile = { actorId: 'a1', profileVisibility: 'friends' as const };
  const remote: Viewer = { id: null, actorId: 'remote' };

  it('shows it to its owner and friends, on other servers too', () => {
    expect(policy.view(olena, profile)).toBe(true);
    expect(policy.view(ivan, profile, true)).toBe(true);
    expect(policy.view(remote, profile, true)).toBe(true);
    expect(policy.view(ivan, profile)).toBe(false);
    expect(policy.view(remote, profile)).toBe(false);
    expect(policy.view(null, profile)).toBe(false);
  });

  it('lets anyone signed in here meet the person, and nobody else', () => {
    expect(policy.meet(ivan, profile)).toBe(true);
    expect(policy.meet(remote, profile)).toBe(false);
    expect(policy.meet(remote, profile, true)).toBe(true);
    expect(policy.meet(null, profile)).toBe(false);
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

  it('shows it to a friend, who counts as signed in', () => {
    expect(
      policy.view(
        remote,
        { actorId: 'olena', profileVisibility: 'signed_in' },
        true,
      ),
    ).toBe(true);
  });
});
