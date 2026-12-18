import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { SignupCodes } from './signup-code.js';

const codesWith = (key: string) =>
  new SignupCodes({ get: () => key } as unknown as ConfigService<Env, true>);

describe('SignupCodes', () => {
  const codes = codesWith('a'.repeat(32));

  it('gives one code per send of a sign-up, the same each time it is asked', () => {
    expect(codes.codeFor('s1', 1)).toBe(codes.codeFor('s1', 1));
    expect(codes.codeFor('s1', 2)).not.toBe(codes.codeFor('s1', 1));
    expect(codes.codeFor('s2', 1)).not.toBe(codes.codeFor('s1', 1));
  });

  it('makes 6 digits, leading zeros kept', () => {
    const all = Array.from({ length: 300 }, (_, i) =>
      codes.codeFor(`s${i}`, 1),
    );
    for (const code of all) expect(code).toMatch(/^\d{6}$/);
    expect(all.some((code) => code.startsWith('0'))).toBe(true);
  });

  it('gives other codes under another JWT_ACCESS_KEY: Redis alone tells none', () => {
    expect(codesWith('b'.repeat(32)).codeFor('s1', 1)).not.toBe(
      codes.codeFor('s1', 1),
    );
  });
});
