import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import { PostPolicy } from './post.policy.js';

const owner = { actorId: 'wall' } as User;
const author = { actorId: 'author' } as User;
const stranger = { actorId: 'stranger' } as User;

describe('PostPolicy', () => {
  const policy = new PostPolicy();
  const wall = (wallPolicy: 'owner_only' | 'signed_in' | 'nobody_else') => ({
    type: 'person' as const,
    actorId: 'wall',
    wallPolicy,
  });

  it("follows a person's wall policy for posting", () => {
    expect(policy.writeOnWall(owner, wall('owner_only'))).toBe(true);
    expect(policy.writeOnWall(stranger, wall('owner_only'))).toBe(false);
    expect(policy.writeOnWall(stranger, wall('signed_in'))).toBe(true);
    expect(policy.writeOnWall(owner, wall('nobody_else'))).toBe(false);
    expect(policy.writeOnWall(stranger, wall('nobody_else'))).toBe(false);
  });

  it("follows a group's post policy and the user's role there", () => {
    const group = (
      postPolicy: 'members' | 'admins',
      role: 'member' | 'admin' | null,
    ) => ({ type: 'group' as const, postPolicy, role });
    expect(policy.writeOnWall(author, group('members', 'member'))).toBe(true);
    expect(policy.writeOnWall(author, group('members', null))).toBe(false);
    expect(policy.writeOnWall(author, group('admins', 'member'))).toBe(false);
    expect(policy.writeOnWall(author, group('admins', 'admin'))).toBe(true);
  });

  it("lets anyone signed in comment on a person's wall, and a group's members on its", () => {
    expect(policy.comment(stranger, 'person', null)).toBe(true);
    expect(policy.comment(stranger, 'group', null)).toBe(false);
    expect(policy.comment(stranger, 'group', 'member')).toBe(true);
  });

  const post = {
    authorActorId: 'author',
    wallActorId: 'wall',
    visibility: 'public' as const,
  };

  it('lets the author edit, and the author or the wall owner delete', () => {
    expect(policy.edit(author, post, null)).toBe(true);
    expect(policy.edit(owner, post, null)).toBe(false);
    expect(policy.delete(author, post, null)).toBe(true);
    expect(policy.delete(owner, post, null)).toBe(true);
    expect(policy.delete(stranger, post, null)).toBe(false);
  });

  it("lets a group's moderators and up delete posts on its wall", () => {
    expect(policy.delete(stranger, post, 'moderator')).toBe(true);
    expect(policy.delete(stranger, post, 'owner')).toBe(true);
    expect(policy.delete(stranger, post, 'member')).toBe(false);
    expect(policy.edit(stranger, post, 'moderator')).toBe(false);
  });

  // What a persona of the person's, or the group, wrote for them.
  const asPersona = {
    ...post,
    authorActorId: 'persona',
    postedByActorId: 'author',
  };
  const asGroup = {
    ...post,
    authorActorId: 'wall',
    postedByActorId: 'author',
  };

  it('lets who wrote it as a persona edit and delete it', () => {
    expect(policy.edit(author, asPersona, 'member')).toBe(true);
    expect(policy.delete(author, asPersona, null)).toBe(true);
    expect(policy.edit(stranger, asPersona, 'member')).toBe(false);
  });

  it('takes a deleted persona’s posts from who wrote them', () => {
    const gone = { ...asPersona, personaDeleted: true };
    expect(policy.edit(author, gone, 'member')).toBe(false);
    expect(policy.delete(author, gone, 'member')).toBe(false);
    expect(policy.delete(stranger, gone, 'moderator')).toBe(true);
  });

  it('lets who wrote as the group change it only while a moderator', () => {
    expect(policy.edit(author, asGroup, 'moderator')).toBe(true);
    expect(policy.edit(author, asGroup, 'member')).toBe(false);
    expect(policy.edit(author, asGroup, null)).toBe(false);
    expect(policy.delete(author, asGroup, 'member')).toBe(false);
    expect(policy.delete(author, asGroup, null)).toBe(false);
  });

  it('lets a member who wrote as the group change it while the group lets members write as it', () => {
    const open = { ...asGroup, membersWriteAsGroup: true };
    expect(policy.edit(author, open, 'member')).toBe(true);
    expect(policy.delete(author, open, 'member')).toBe(true);
    expect(policy.edit(author, open, null)).toBe(false);
    expect(policy.delete(author, open, null)).toBe(false);
    // Other members don't change what the group wrote, whoever wrote it.
    expect(policy.edit(stranger, open, 'member')).toBe(false);
    expect(policy.delete(stranger, open, 'member')).toBe(false);
  });

  it('pins only for moderators, whoever may write as the group', () => {
    const open = { ...asGroup, membersWriteAsGroup: true };
    expect(policy.pin(author, open, 'group', 'member')).toBe(false);
    expect(policy.pin(author, open, 'group', 'moderator')).toBe(true);
  });

  it('shows a members-only post to who wrote it as a persona only while a member, as view’s SQL twin does', () => {
    const closed = { ...asPersona, visibility: 'followers' as const };
    expect(policy.view(author, closed, null)).toBe(false);
    expect(policy.view(author, closed, 'member')).toBe(true);
  });

  it('lets any moderator edit what was written as the group, not as a persona', () => {
    expect(policy.edit(stranger, asGroup, 'moderator')).toBe(true);
    expect(policy.edit(stranger, asGroup, 'member')).toBe(false);
    expect(policy.edit(stranger, asPersona, 'moderator')).toBe(false);
    expect(policy.delete(stranger, asPersona, 'moderator')).toBe(true);
  });

  it('shows followers-only posts to their author, the wall owner and group members', () => {
    const limited = { ...post, visibility: 'followers' as const };
    expect(policy.view(null, post, null)).toBe(true);
    expect(policy.view(null, { ...post, visibility: 'wall_only' }, null)).toBe(
      true,
    );
    expect(policy.view(null, limited, null)).toBe(false);
    expect(policy.view(stranger, limited, null)).toBe(false);
    expect(policy.view(author, limited, null)).toBe(true);
    expect(policy.view(owner, limited, null)).toBe(true);
    expect(policy.view(stranger, limited, 'member')).toBe(true);
  });

  it("shows the wall owner's friends only the followers-only posts the owner wrote there", () => {
    const owners = {
      authorActorId: 'wall',
      wallActorId: 'wall',
      visibility: 'followers' as const,
    };
    const guests = { ...owners, authorActorId: 'author' };
    expect(policy.view(stranger, owners, null, true)).toBe(true);
    expect(policy.view(stranger, guests, null, true)).toBe(false);
    expect(policy.view(null, owners, null, true)).toBe(false);
    expect(policy.view(null, guests, null, true)).toBe(false);
    expect(policy.view(stranger, owners, null, false)).toBe(false);
  });
});

describe('PostPolicy, for a person of another server', () => {
  const policy = new PostPolicy();
  // A member of the group on another Pletyvo server: no local account.
  const remote: Viewer = { id: null, actorId: 'remote' };
  const membersOnly = {
    authorActorId: 'author',
    wallActorId: 'group',
    visibility: 'followers' as const,
    deletedAt: null,
  } as unknown as Parameters<PostPolicy['view']>[1];

  it("reads a group's members-only post as an active member, not otherwise", () => {
    expect(policy.view(remote, membersOnly, 'member')).toBe(true);
    expect(policy.view(remote, membersOnly, null)).toBe(false);
  });

  it("comments on a group's post as an active member, not otherwise", () => {
    expect(policy.comment(remote, 'group', 'member')).toBe(true);
    expect(policy.comment(remote, 'group', null)).toBe(false);
  });

  it('deletes their own comment, not someone else’s', () => {
    const own = { ...membersOnly, authorActorId: 'remote' };
    expect(policy.delete(remote, own, 'member')).toBe(true);
    expect(policy.delete(remote, membersOnly, 'member')).toBe(false);
  });
});
