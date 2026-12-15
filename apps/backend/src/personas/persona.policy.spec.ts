import type { User } from '../users/user.entity.js';
import type { PersonaOwnerVisibility } from './persona-options.js';
import { PersonaPolicy } from './persona.policy.js';

const owner = { actorId: 'owner' } as User;
const other = { actorId: 'other' } as User;
const persona = (ownerVisibleTo: PersonaOwnerVisibility) => ({
  ownerActorId: 'owner',
  ownerVisibleTo,
  deletedAt: null,
});

describe('PersonaPolicy', () => {
  const policy = new PersonaPolicy();

  it('shows its owner to the owner, whatever their role', () => {
    expect(policy.seeOwner(owner, persona('moderators'), null)).toBe(true);
    expect(policy.seeOwner(owner, persona('moderators'), 'member')).toBe(true);
  });

  it('shows its owner to moderators and up, always', () => {
    expect(policy.seeOwner(other, persona('moderators'), 'moderator')).toBe(
      true,
    );
    expect(policy.seeOwner(other, persona('moderators'), 'owner')).toBe(true);
  });

  it('shows its owner to members only when the owner lets them', () => {
    expect(policy.seeOwner(other, persona('moderators'), 'member')).toBe(false);
    expect(policy.seeOwner(other, persona('members'), 'member')).toBe(true);
  });

  it('shows its owner to nobody outside the group', () => {
    expect(policy.seeOwner(other, persona('members'), null)).toBe(false);
    expect(policy.seeOwner(null, persona('members'), null)).toBe(false);
  });

  it('shows who was behind a deleted persona to moderators alone', () => {
    const gone = { ...persona('members'), deletedAt: new Date() };
    expect(policy.seeOwner(other, gone, 'member')).toBe(false);
    expect(policy.seeOwner(other, gone, 'moderator')).toBe(true);
    expect(policy.seeOwner(owner, gone, null)).toBe(true);
  });

  it('lets only its owner manage it, while a member', () => {
    expect(policy.manage(owner, persona('members'), 'member')).toBe(true);
    expect(policy.manage(owner, persona('members'), null)).toBe(false);
    expect(policy.manage(other, persona('members'), 'owner')).toBe(false);
  });
});
