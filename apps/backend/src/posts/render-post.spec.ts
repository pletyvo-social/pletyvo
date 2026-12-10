import { renderPlainText } from './render-post.js';

describe('renderPlainText', () => {
  it('makes paragraphs and line breaks', () => {
    expect(renderPlainText('one\ntwo\n\nthree')).toBe(
      '<p>one<br>two</p><p>three</p>',
    );
  });

  it.each([
    [
      '<script>alert(1)</script>',
      '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    ],
    [
      '"><img src=x onerror=alert(1)>',
      '<p>&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</p>',
    ],
    ["it's & co", '<p>it&#39;s &amp; co</p>'],
  ])('escapes %j', (text, html) => {
    expect(renderPlainText(text)).toBe(html);
  });

  it('links web addresses, leaving sentence punctuation outside', () => {
    expect(renderPlainText('See https://example.org/a?b=1&c=2.')).toBe(
      '<p>See <a href="https://example.org/a?b=1&amp;c=2" rel="nofollow noopener noreferrer ugc" target="_blank">https://example.org/a?b=1&amp;c=2</a>.</p>',
    );
  });

  it.each([
    [
      'https://en.wikipedia.org/wiki/Function_(mathematics)',
      'https://en.wikipedia.org/wiki/Function_(mathematics)',
      '',
    ],
    [
      '(see https://en.wikipedia.org/wiki/Function_(mathematics)).',
      'https://en.wikipedia.org/wiki/Function_(mathematics)',
      ').',
    ],
    ['(see https://example.org/a)', 'https://example.org/a', ')'],
    ['[https://example.org/a[1]]!', 'https://example.org/a[1]', ']!'],
  ])('keeps brackets the address opened: %j', (text, url, after) => {
    const link = `<a href="${url}" rel="nofollow noopener noreferrer ugc" target="_blank">${url}</a>`;
    expect(renderPlainText(text)).toContain(`${link}${after}</p>`);
  });

  it('trims a long run of punctuation in linear time', () => {
    // Quadratic, this took seconds.
    const text = `https://example.org/${'.'.repeat(50_000)}a`;
    const started = performance.now();
    renderPlainText(text);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('never links other schemes, nor lets a quote end the attribute', () => {
    expect(renderPlainText('javascript:alert(1)')).toBe(
      '<p>javascript:alert(1)</p>',
    );
    const html = renderPlainText('https://x.org/"onmouseover="alert(1)');
    expect(html).toContain('href="https://x.org/"');
    expect(html).not.toMatch(/<a [^>]*onmouseover/);
  });
});
