import type { User } from '../users/user.entity.js';
import { PostPolicy } from './post.policy.js';

const owner = { actorId: 'wall' } as User;
const author = { actorId: 'author' } as User;
const stranger = { actorId: 'stranger' } as User;

describe('PostPolicy', () => {
  const policy = new PostPolicy();
  const wall = (wallPolicy: 'owner_only' | 'signed_in' | 'nobody_else') => ({
    actorId: 'wall',
    wallPolicy,
  });

  it('follows the wall policy for posting', () => {
    expect(policy.writeOnWall(owner, wall('owner_only'))).toBe(true);
    expect(policy.writeOnWall(stranger, wall('owner_only'))).toBe(false);
    expect(policy.writeOnWall(stranger, wall('signed_in'))).toBe(true);
    expect(policy.writeOnWall(owner, wall('nobody_else'))).toBe(false);
    expect(policy.writeOnWall(stranger, wall('nobody_else'))).toBe(false);
  });

  const post = {
    authorActorId: 'author',
    wallActorId: 'wall',
    visibility: 'public' as const,
  };

  it('lets the author edit, and the author or the wall owner delete', () => {
    expect(policy.edit(author, post)).toBe(true);
    expect(policy.edit(owner, post)).toBe(false);
    expect(policy.delete(author, post)).toBe(true);
    expect(policy.delete(owner, post)).toBe(true);
    expect(policy.delete(stranger, post)).toBe(false);
  });

  it('shows followers-only posts to their author and the wall owner only, for now', () => {
    const limited = { ...post, visibility: 'followers' as const };
    expect(policy.view(null, post)).toBe(true);
    expect(policy.view(null, { ...post, visibility: 'wall_only' })).toBe(true);
    expect(policy.view(null, limited)).toBe(false);
    expect(policy.view(stranger, limited)).toBe(false);
    expect(policy.view(author, limited)).toBe(true);
    expect(policy.view(owner, limited)).toBe(true);
  });
});
