import {
  blockedDomainRuleSchema,
  canonicalHost,
  hostCandidates,
  ruleMatches,
} from './blocked-domains.js';

describe('canonicalHost', () => {
  it.each([
    ['A.SomeServer.RU.', 'a.someserver.ru'],
    ['a.someserver.ru:443', 'a.someserver.ru'],
    ['[::1]:3000', '::1'],
    ['::1', '::1'],
    ['127.0.0.1', '127.0.0.1'],
    ['127.0.0.1:8080', '127.0.0.1'],
    ['сервер.рф', 'xn--b1afb6bcb.xn--p1ai'],
  ])('%s is %s', (input, expected) =>
    expect(canonicalHost(input)).toBe(expected),
  );

  it.each(['a b', '', 'a/b'])('is null for %j, which is no host', (input) =>
    expect(canonicalHost(input)).toBeNull(),
  );
});

describe('hostCandidates', () => {
  it('lists every suffix, longest first', () =>
    expect(hostCandidates('a.b.ru')).toEqual(['a.b.ru', 'b.ru', 'ru']));

  it('lists an IP alone', () => {
    expect(hostCandidates('127.0.0.1')).toEqual(['127.0.0.1']);
    expect(hostCandidates('::1')).toEqual(['::1']);
  });

  it.each([
    ['ru', 'notru'],
    ['ru', 'evilru.com'],
    ['someserver.ru', 'someserver.ru.evil.com'],
    ['someserver.ru', 'othersomeserver.ru'],
    ['0.1', '127.0.0.1'],
  ])('rule %s does not match %s', (rule, host) =>
    expect(ruleMatches(rule, host)).toBe(false),
  );

  it.each([
    ['ru', 'ru'],
    ['ru', 'a.b.ru'],
    ['someserver.ru', 'a.someserver.ru'],
    ['xn--p1ai', 'xn--b1afb6bcb.xn--p1ai'],
    ['127.0.0.1', '127.0.0.1'],
  ])('rule %s matches %s', (rule, host) =>
    expect(ruleMatches(rule, host)).toBe(true),
  );
});

describe('blockedDomainRuleSchema', () => {
  it.each([
    [' RU ', 'ru'],
    ['*.ru', 'ru'],
    ['someserver.ru.', 'someserver.ru'],
    ['рф', 'xn--p1ai'],
    ['127.0.0.1', '127.0.0.1'],
    ['[::1]', '::1'],
    ['::1', '::1'],
    ['0:0:0:0:0:0:0:1', '::1'],
  ])('%j is stored as %s', (input, rule) =>
    expect(blockedDomainRuleSchema.parse(input)).toBe(rule),
  );

  it.each([
    '',
    '*.',
    'https://ru',
    'ru/x',
    'ru?x',
    'ru#x',
    'ru\\x',
    'ru:443',
    'a*.ru',
    '*',
    'a b.ru',
    '-a.ru',
    'a-.ru',
    'a..ru',
    `${'a'.repeat(64)}.ru`,
    `${'a.'.repeat(127)}ru`,
  ])('refuses %j', (input) =>
    expect(blockedDomainRuleSchema.safeParse(input).success).toBe(false),
  );
});
