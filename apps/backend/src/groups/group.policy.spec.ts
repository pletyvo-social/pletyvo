import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import {
  canPostInGroup,
  canWriteAsGroup,
  type GroupRole,
} from './group-options.js';
import { GroupPolicy } from './group.policy.js';

const me = { actorId: 'me' } as User;
const target = (role: GroupRole, memberActorId = 'other') => ({
  memberActorId,
  role,
  status: 'active' as const,
});

describe('GroupPolicy', () => {
  const policy = new GroupPolicy();

  it('lets admins and owners edit, and moderators and up moderate', () => {
    expect(policy.edit(me, 'owner')).toBe(true);
    expect(policy.edit(me, 'admin')).toBe(true);
    expect(policy.edit(me, 'moderator')).toBe(false);
    expect(policy.edit(me, null)).toBe(false);
    expect(policy.moderate(me, 'moderator')).toBe(true);
    expect(policy.moderate(me, 'member')).toBe(false);
    expect(policy.moderate(me, null)).toBe(false);
  });

  it('bans and removes only people of lower rank, never oneself', () => {
    expect(policy.ban(me, 'moderator', target('member'))).toBe(true);
    expect(policy.ban(me, 'moderator', target('moderator'))).toBe(false);
    expect(policy.ban(me, 'admin', target('moderator'))).toBe(true);
    expect(policy.ban(me, 'member', target('member'))).toBe(false);
    expect(policy.remove(me, 'admin', target('admin'))).toBe(false);
    expect(policy.remove(me, 'owner', target('member', 'me'))).toBe(false);
  });

  it('never lets anyone else remove, ban or demote an owner', () => {
    const owner = target('owner');
    expect(policy.ban(me, 'owner', owner)).toBe(false);
    expect(policy.remove(me, 'owner', owner)).toBe(false);
    expect(policy.setRole(me, 'owner', owner, 'member')).toBe(false);
  });

  it('lets admins give roles below their own, and owners any', () => {
    expect(policy.setRole(me, 'admin', target('member'), 'moderator')).toBe(
      true,
    );
    expect(policy.setRole(me, 'admin', target('moderator'), 'member')).toBe(
      true,
    );
    expect(policy.setRole(me, 'admin', target('member'), 'admin')).toBe(false);
    expect(policy.setRole(me, 'admin', target('admin'), 'member')).toBe(false);
    expect(policy.setRole(me, 'moderator', target('member'), 'moderator')).toBe(
      false,
    );
    expect(policy.setRole(me, 'owner', target('admin'), 'owner')).toBe(true);
    expect(policy.setRole(me, 'owner', target('member'), 'admin')).toBe(true);
  });

  it('lets anyone step down, but not up', () => {
    expect(policy.setRole(me, 'owner', target('owner', 'me'), 'admin')).toBe(
      true,
    );
    expect(policy.setRole(me, 'admin', target('admin', 'me'), 'member')).toBe(
      true,
    );
    expect(policy.setRole(me, 'member', target('member', 'me'), 'owner')).toBe(
      false,
    );
  });
});

describe('canPostInGroup', () => {
  it('lets members post, or only admins and owners', () => {
    expect(canPostInGroup('member', 'members')).toBe(true);
    expect(canPostInGroup(null, 'members')).toBe(false);
    expect(canPostInGroup('moderator', 'admins')).toBe(false);
    expect(canPostInGroup('admin', 'admins')).toBe(true);
    expect(canPostInGroup('owner', 'admins')).toBe(true);
  });
});

describe('canWriteAsGroup', () => {
  it('lets moderators and up write as the group, and members when it lets them', () => {
    expect(canWriteAsGroup('member', false)).toBe(false);
    expect(canWriteAsGroup('moderator', false)).toBe(true);
    expect(canWriteAsGroup('owner', false)).toBe(true);
    expect(canWriteAsGroup('member', true)).toBe(true);
    expect(canWriteAsGroup(null, true)).toBe(false);
  });
});

describe('GroupPolicy.seeMembers', () => {
  const policy = new GroupPolicy();
  const user = { actorId: 'me' } as User;
  it('shows members to anyone, or to moderators and up when hidden', () => {
    expect(policy.seeMembers(user, null, { membersHidden: false })).toBe(true);
    expect(policy.seeMembers(user, null, { membersHidden: true })).toBe(false);
    expect(policy.seeMembers(user, 'member', { membersHidden: true })).toBe(
      false,
    );
    expect(policy.seeMembers(user, 'moderator', { membersHidden: true })).toBe(
      true,
    );
  });
});

describe('GroupPolicy, for a person of another server', () => {
  const policy = new GroupPolicy();
  const remote: Viewer = { id: null, actorId: 'remote' };

  it('gives a member of another server no say over the group', () => {
    expect(policy.edit(remote, 'member')).toBe(false);
    expect(policy.moderate(remote, 'member')).toBe(false);
  });

  it('shows them the members unless the group hides them', () => {
    expect(policy.seeMembers(remote, 'member', { membersHidden: false })).toBe(
      true,
    );
    expect(policy.seeMembers(remote, 'member', { membersHidden: true })).toBe(
      false,
    );
  });
});
