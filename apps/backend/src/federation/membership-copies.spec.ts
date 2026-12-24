import {
  membershipRef,
  readMembershipRef,
  stepFor,
} from './membership-copies.js';

const OLD = '019b0000-0000-7000-8000-000000000001';
const NOW = '019b0000-0000-7000-8000-000000000002';
const NEXT = '019b0000-0000-7000-8000-000000000003';
const GROUP = 'https://a.example/groups/kino';

describe('stepFor', () => {
  const copy = { originId: NOW, revision: 2 };

  it.each([
    ['a first membership', null, null, { id: NOW, revision: 0 }, 'insert'],
    ['one that ended', null, NOW, { id: NOW, revision: 9 }, 'ignore'],
    ['one before the ended one', null, NOW, { id: OLD, revision: 0 }, 'ignore'],
    ['one after the ended one', null, NOW, { id: NEXT, revision: 0 }, 'insert'],
    ['a newer revision', copy, null, { id: NOW, revision: 3 }, 'update'],
    ['the same revision', copy, null, { id: NOW, revision: 2 }, 'update'],
    ['an older revision', copy, null, { id: NOW, revision: 1 }, 'ignore'],
    ['an older membership', copy, null, { id: OLD, revision: 9 }, 'ignore'],
    ['a newer membership', copy, OLD, { id: NEXT, revision: 0 }, 'replace'],
    [
      'a copy with no id yet',
      { originId: null, revision: 0 },
      null,
      { id: NOW, revision: 1 },
      'update',
    ],
    ['no id, no copy', null, NOW, null, 'insert'],
    ['no id, a copy', copy, null, null, 'update'],
  ] as const)('%s', (_name, held, ended, ref, step) => {
    expect(stepFor(held, ended, ref)).toBe(step);
  });
});

describe('the address of a membership', () => {
  it('is read as it was written', () => {
    const uri = membershipRef(new URL(GROUP), NOW, 4).href;
    expect(uri).toBe(`${GROUP}#memberships/${NOW}/4`);
    expect(readMembershipRef(GROUP, uri)).toEqual({ id: NOW, revision: 4 });
  });

  it('may leave the revision out', () => {
    const uri = membershipRef(new URL(GROUP), NOW).href;
    expect(readMembershipRef(GROUP, uri)).toEqual({ id: NOW, revision: 0 });
  });

  it.each([
    undefined,
    `https://b.example/groups/kino#memberships/${NOW}/4`,
    `${GROUP}#memberships/none/4`,
    `${GROUP}#memberships/${NOW}/-1`,
    `${GROUP}#memberships/${NOW}/4/5`,
    `${GROUP}#memberships/${NOW}/99999999999`,
  ])('is nothing else: %s', (uri) => {
    expect(readMembershipRef(GROUP, uri)).toBeNull();
  });
});
