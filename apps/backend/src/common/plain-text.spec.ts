import {
  normalizePlainText,
  optionalPlainText,
  plainText,
} from './plain-text.js';

describe('normalizePlainText', () => {
  it('drops control and invisible formatting characters', () => {
    expect(normalizePlainText('a\u0000b\u0007c')).toBe('abc');
    // A right-to-left override would show "evil.com/txt.exe" backwards.
    expect(normalizePlainText('see ‮exe.txt')).toBe('see exe.txt');
    expect(normalizePlainText('zero​width﻿')).toBe('zerowidth');
  });

  it('keeps emoji joined', () => {
    expect(normalizePlainText('👩‍💻')).toBe('👩‍💻');
  });

  it('keeps markup as text', () => {
    expect(normalizePlainText('<b>hi</b> & <script>')).toBe(
      '<b>hi</b> & <script>',
    );
  });

  it('composes characters (NFC)', () => {
    expect(normalizePlainText('ï')).toBe('ï');
  });

  it('keeps paragraphs in multiline text, with one blank line at most', () => {
    expect(
      normalizePlainText(' one  \r\ntwo\r\n\r\n\r\n\n three \n', {
        multiline: true,
      }),
    ).toBe('one\ntwo\n\n three');
  });

  it('puts single-line text on one line', () => {
    expect(normalizePlainText('Олена\n\tКовальчук ')).toBe('Олена Ковальчук');
    expect(normalizePlainText('a  \n \n  b   c\u00a0 d')).toBe(
      'a b   c\u00a0 d',
    );
  });

  it('normalizes a long run of spaces in linear time', () => {
    // Quadratic, this took seconds.
    const started = performance.now();
    normalizePlainText(`${' '.repeat(64_000)}x`);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('plainText schemas', () => {
  it('counts the length after normalizing', () => {
    expect(plainText(3).safeParse('ab​​c').success).toBe(true);
    expect(plainText(3).safeParse('abcd').success).toBe(false);
    expect(plainText(3).safeParse('​').success).toBe(false);
  });

  it('turns empty optional text into null', () => {
    expect(optionalPlainText(10).parse('  ')).toBeNull();
    expect(optionalPlainText(10).parse(null)).toBeNull();
    expect(optionalPlainText(10).parse(' hi ')).toBe('hi');
  });
});
