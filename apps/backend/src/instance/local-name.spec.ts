import {
  isValidLocalName,
  localNameSchema,
  RESERVED_NAMES,
} from './local-name.js';

describe('local names', () => {
  it.each(['ivan', 'kyiv_cats', 'abc', 'a'.repeat(30), 'user_2025', '___'])(
    'accepts %j',
    (name) => {
      expect(isValidLocalName(name)).toBe(true);
      expect(localNameSchema.safeParse(name)).toEqual({
        success: true,
        data: name,
      });
    },
  );

  it.each([
    ['too short', 'ab'],
    ['too long', 'a'.repeat(31)],
    ['a hyphen', 'kyiv-cats'],
    ['a dot', 'ivan.k'],
    ['Cyrillic', 'іван'],
    ['a space', 'ivan k'],
    ['an @', 'ivan@x'],
    ['empty', ''],
  ])('refuses %s', (_, name) => {
    expect(isValidLocalName(name)).toBe(false);
    const result = localNameSchema.safeParse(name);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toContain(
      'validation.localName.format',
    );
  });

  it.each([
    'admin',
    'api',
    'inbox',
    'users',
    'groups',
    'posts',
    'nodeinfo',
    'settings',
    'mine',
  ])('refuses the reserved name %j', (name) => {
    expect(isValidLocalName(name)).toBe(false);
    const result = localNameSchema.safeParse(name);
    expect(result.error?.issues[0].message).toContain(
      'validation.localName.reserved',
    );
  });

  it('trims and lower-cases input before checking it', () => {
    expect(localNameSchema.parse('  Ivan_K ')).toBe('ivan_k');
    expect(localNameSchema.safeParse('ADMIN').success).toBe(false);
  });

  it('lists only names the pattern would otherwise accept', () => {
    for (const name of RESERVED_NAMES)
      expect(name).toMatch(/^[a-z0-9_]{3,30}$/);
  });
});
