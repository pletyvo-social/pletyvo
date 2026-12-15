import { actorIdentifier, parseActorIdentifier } from './actor-identifier.js';

describe('actor identifiers', () => {
  it('names people and groups by their path', () => {
    expect(actorIdentifier({ type: 'person', name: 'olena' })).toBe(
      'users/olena',
    );
    expect(actorIdentifier({ type: 'group', name: 'makers_ua' })).toBe(
      'groups/makers_ua',
    );
  });

  it('reads back what it builds', () => {
    expect(parseActorIdentifier('users/olena')).toEqual({
      type: 'person',
      name: 'olena',
    });
    expect(parseActorIdentifier('groups/makers_ua')).toEqual({
      type: 'group',
      name: 'makers_ua',
    });
  });

  it('names personas by their path too', () => {
    expect(actorIdentifier({ type: 'persona', name: 'p_abc123def456' })).toBe(
      'personas/p_abc123def456',
    );
    expect(parseActorIdentifier('personas/p_abc123def456')).toEqual({
      type: 'persona',
      name: 'p_abc123def456',
    });
  });

  it('names no actor for any other path', () => {
    for (const path of [
      'users/Olena',
      'users/ol',
      'users/olena/inbox',
      'api/v1/posts',
      'posts/olena',
      'users/',
      '/users/olena',
      '',
    ]) {
      expect(parseActorIdentifier(path)).toBeNull();
    }
  });

  it('refuses to build one from an invalid name', () => {
    expect(() => actorIdentifier({ type: 'person', name: 'Olena' })).toThrow();
  });
});
