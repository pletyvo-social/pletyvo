import * as crypto from 'node:crypto';
import {
  hashSignupCode,
  newSignupCode,
  sameSignupCode,
} from './signup-code.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomInt: vi.fn(actual.randomInt) };
});

describe('sign-up codes', () => {
  afterEach(() => vi.mocked(crypto.randomInt).mockRestore());

  it('pads codes to 6 digits', () => {
    vi.mocked(crypto.randomInt).mockReturnValueOnce(4213 as never);
    expect(newSignupCode()).toBe('004213');
  });

  it('makes 6-digit codes', () => {
    for (let i = 0; i < 50; i++) expect(newSignupCode()).toMatch(/^\d{6}$/);
  });

  it('matches only the same code for the same sign-up', () => {
    const hash = hashSignupCode('s1', '004213');
    expect(hash).not.toContain('004213');
    expect(sameSignupCode(hash, 's1', '004213')).toBe(true);
    expect(sameSignupCode(hash, 's1', '4213')).toBe(false);
    expect(sameSignupCode(hash, 's1', '004214')).toBe(false);
    expect(sameSignupCode(hash, 's2', '004213')).toBe(false);
  });
});
