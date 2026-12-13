import { optionalPlainText } from '../common/plain-text.js';
import { htmlToPlainText } from './remote-text.js';

describe('htmlToPlainText', () => {
  it('reads a Mastodon post: mentions, hashtags and a URL split across spans', () => {
    const html =
      '<p><span class="h-card" translate="no"><a href="https://social.example/@olena" class="u-url mention">@<span>olena</span></a></span> look at this</p>' +
      '<p><a href="https://example.org/a/very/long/path?x=1" target="_blank" rel="nofollow noopener noreferrer"><span class="invisible">https://</span><span class="ellipsis">example.org/a/very/</span><span class="invisible">long/path?x=1</span></a><br />second line <a href="https://social.example/tags/pletyvo" class="mention hashtag" rel="tag">#<span>pletyvo</span></a></p>';
    expect(htmlToPlainText(html, 500)).toBe(
      '@olena look at this\n\nhttps://example.org/a/very/long/path?x=1\nsecond line #pletyvo',
    );
  });

  it('drops scripts and styles with what is inside them', () => {
    expect(
      htmlToPlainText(
        '<p>a<script type="text/javascript">alert("<p>x</p>")</script>b</p><STYLE>p { color: red }</STYLE><p>c</p>',
        100,
      ),
    ).toBe('ab\n\nc');
    // Unclosed, it runs to the end, as in a browser.
    expect(htmlToPlainText('before<script>never shown', 100)).toBe('before');
  });

  it('keeps the text after a script whose body has characters that lower-case longer', () => {
    // `İ` lower-cases to two code units, which would shift the end tag's place.
    expect(
      htmlToPlainText('<script>İİİİİİİİ</script>visible<p>more</p>', 100),
    ).toBe('visible\n\nmore');
    expect(
      htmlToPlainText('<style>İİİİİİİİ</STYLE>visible', 100),
    ).toBe('visible');
  });

  it('ends a script at its own end tag, not at one that only starts with its name', () => {
    expect(
      htmlToPlainText('a<script>x</scriptfoo>hidden</script>b', 100),
    ).toBe('ab');
    expect(htmlToPlainText('a<script>x</script >b', 100)).toBe('ab');
    expect(htmlToPlainText('a<script>x</script/>b', 100)).toBe('ab');
    expect(htmlToPlainText('a<script>x</scriptfoo>hidden', 100)).toBe('a');
  });

  it('decodes entities, and leaves unknown ones as text', () => {
    expect(
      htmlToPlainText(
        '<p>&lt;b&gt; &amp; &quot;q&quot; &apos;a&apos; a&nbsp;b &#1054;&#x43B;&#X435; &#x1F600; &copy; &#xD800; &amp</p>',
        100,
      ),
    ).toBe('<b> & "q" \'a\' a b Оле 😀 &copy; &#xD800; &amp');
    // Decoded markup is text: it starts no tag.
    expect(htmlToPlainText('&lt;script&gt;x&lt;/script&gt;', 100)).toBe(
      '<script>x</script>',
    );
  });

  it('keeps the text of nested tags, and breaks blocks into paragraphs', () => {
    expect(
      htmlToPlainText(
        '<div><h1>Title</h1><blockquote><p>quoted <em>and <strong>bold</strong></em></p></blockquote><ul><li>one</li><li>two</li></ul>end</div>',
        200,
      ),
    ).toBe('Title\n\nquoted and bold\n\none\n\ntwo\n\nend');
  });

  it('reads whitespace as a browser does, except in pre', () => {
    expect(
      htmlToPlainText(
        '<p>\n  one\n  two  </p>\n<pre>  indented\n    code</pre>',
        200,
      ),
    ).toBe('one two\n\n  indented\n    code');
    expect(htmlToPlainText('a<br>\n b<br/>c', 100)).toBe('a\nb\nc');
  });

  it('skips comments, doctypes, and attributes holding >', () => {
    expect(
      htmlToPlainText(
        '<!DOCTYPE html><!-- <p>hidden</p> --><a title="1 > 0" href=\'x\'>link</a> 2 < 3',
        100,
      ),
    ).toBe('link 2 < 3');
    expect(htmlToPlainText('a<!-- never closed <p>b</p>', 100)).toBe('a');
  });

  it('cuts to max characters, the ellipsis included', () => {
    const long = `<p>${'abc '.repeat(100)}</p>`;
    const text = htmlToPlainText(long, 300);
    expect(text).toHaveLength(300);
    expect(text.endsWith('abc abc…')).toBe(true);
    expect(htmlToPlainText('<p>abc</p>', 3)).toBe('abc');
    expect(htmlToPlainText('<p>abcd</p>', 3)).toBe('ab…');
    // No space left before the ellipsis.
    expect(htmlToPlainText('<p>ab cd</p>', 4)).toBe('ab…');
  });

  it('never splits a character in two when it cuts', () => {
    const html = `a${'😀'.repeat(10)}`;
    expect(htmlToPlainText(html, 4)).toBe('a😀…');
    // Half an emoji would be left at 3: it goes too.
    expect(htmlToPlainText(html, 3)).toBe('a…');
  });

  it('gives a friend request message that passes its schema at the limit', () => {
    const schema = optionalPlainText(300, { multiline: true });
    for (const html of [
      `<p>${'я'.repeat(400)}</p>`,
      `<p>${'😀'.repeat(400)}</p>`,
      `<p>${'x'.repeat(299)}</p><p>y</p>`,
    ]) {
      const text = htmlToPlainText(html, 300);
      expect(text.length).toBeLessThanOrEqual(300);
      expect(schema.parse(text)).toBe(text);
    }
  });

  it('reads hostile markup in one pass', () => {
    // Each would make a backtracking pattern rescan the rest from every `<`.
    for (const unit of ['<a ', '<a title="', '<!--', '<script>', '<p>&#']) {
      const started = performance.now();
      htmlToPlainText(unit.repeat(200_000), 300);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });

  it('is empty for markup with no text', () => {
    expect(htmlToPlainText('<p> </p><br><script>x</script>', 100)).toBe('');
  });
});
