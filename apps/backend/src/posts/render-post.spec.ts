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

  it('never links other schemes, nor lets a quote end the attribute', () => {
    expect(renderPlainText('javascript:alert(1)')).toBe(
      '<p>javascript:alert(1)</p>',
    );
    const html = renderPlainText('https://x.org/"onmouseover="alert(1)');
    expect(html).toContain('href="https://x.org/"');
    expect(html).not.toMatch(/<a [^>]*onmouseover/);
  });
});
