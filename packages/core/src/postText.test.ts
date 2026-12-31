import { describe, expect, it } from 'vitest'
import { parsePost, type PostParagraph, postPlainText, postSource } from './postText'

/** A post as it reads: a line per paragraph and break, links as [text](address). */
function read(paragraphs: PostParagraph[]): string {
  return paragraphs
    .map((pieces) =>
      pieces.map((piece) => (piece === 'break' ? '\n' : piece.href ? `[${piece.text}](${piece.href})` : piece.text)).join(''),
    )
    .join('\n¶\n')
}

const shown = (html: string) => read(parsePost(html))

describe('parsePost', () => {
  it('reads what the server makes: paragraphs, line breaks and links', () => {
    const rel = 'rel="nofollow noopener noreferrer ugc" target="_blank"'
    expect(
      parsePost(
        `<p>Hi,<br>see <a href="https://example.org/a?b=1&amp;c=2" ${rel}>https://example.org/a?b=1&amp;c=2</a></p><p>&lt;script&gt; is just text</p>`,
      ),
    ).toEqual([
      [
        { text: 'Hi,' },
        'break',
        { text: 'see ' },
        { text: 'https://example.org/a?b=1&c=2', href: 'https://example.org/a?b=1&c=2' },
      ],
      [{ text: '<script> is just text' }],
    ])
  })

  it('gives every character back that the server escaped, once', () => {
    expect(shown('<p>&quot;R&amp;D&quot; &#39;x&#39; 1 &lt; 2 &gt; 0, &amp;lt; and &amp;amp;</p>')).toBe(
      `"R&D" 'x' 1 < 2 > 0, &lt; and &amp;`,
    )
    expect(shown('<p>&#1110;&#x457; &#128512; &#0; &#xD800; &#x110000; &bogus; &</p>')).toBe('ії 😀 � � � &bogus; &')
  })

  it('shows spaces as a browser does: one of several, none at the ends of a line', () => {
    expect(shown('<p> a  b\n c <br> d </p>')).toBe('a b c\nd')
    expect(shown('<p>see <a href="https://a.example"> here </a> now</p>')).toBe('see [here ](https://a.example)now')
  })

  it('has no empty paragraphs, and no line after the last one', () => {
    expect(shown('')).toBe('')
    expect(shown('<p></p><p> </p><p>a<br></p><p><br></p><p>b</p>')).toBe('a\n¶\nb')
    expect(shown('<p>a<br><br>b</p>')).toBe('a\n\nb')
  })

  it('keeps text outside paragraphs, apart from them', () => {
    expect(shown('Вступ<p>Суть</p>Кінець')).toBe('Вступ\n¶\nСуть\n¶\nКінець')
  })

  describe('drops everything but p, br and http(s) links', () => {
    it.each([
      ['a script with its code', '<p>a</p><script>alert(document.cookie)</script><p>b</p>', 'a\n¶\nb'],
      ['a style sheet with its rules', '<style>body { display: none }</style><p>a</p>', 'a'],
      ['a drawing with its text', '<p>a<svg><text>click</text></svg>b</p>', 'ab'],
      ['one inside another', '<p>a<svg><svg>x</svg>y</svg>b</p>', 'ab'],
      ['a page inside the page', '<p>a<iframe src="https://evil.example">x</iframe>b</p>', 'ab'],
      ['a video with its words', '<p>a<video src=x>no video</video>b</p>', 'ab'],
      ['a script nobody closed, and all after it', '<p>a</p><script>alert(1)<p>b</p>', 'a'],
      ['a comment', '<p>a<!--<img src=x onerror=alert(1)>-->b</p>', 'ab'],
      ['an empty comment', '<p>a<!-->b<!--->c</p>', 'abc'],
      ['a comment nobody closed', '<p>a<!-- b</p>', 'a'],
      ['a doctype and an instruction', '<!DOCTYPE html><?php x ?><p>a</p>', 'a'],
      ['other tags, keeping their words', '<p><b onclick="x()">жирно</b> <img src=x onerror=alert(1)><i>так</i></p>', 'жирно так'],
      ['a tag nobody closed', '<p>a</p><b title="x', 'a'],
      ['handlers and styles', '<p onclick="alert(1)" style="position:fixed">hi</p>', 'hi'],
    ])('%s', (_name, html, text) => {
      expect(shown(html)).toBe(text)
    })

    it.each([
      ['javascript:', '<a href="javascript:alert(1)">click</a>'],
      ['JaVaScRiPt:', '<a href="JaVaScRiPt:alert(1)">click</a>'],
      ['javascript: after white space', '<a href=" \t\njavascript:alert(1)">click</a>'],
      ['javascript: in entities', '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">click</a>'],
      ['javascript: with a tab inside', '<a href="java&#x09;script:alert(1)">click</a>'],
      ['data:', '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">click</a>'],
      ['vbscript:', '<a href="vbscript:msgbox(1)">click</a>'],
      ['tel:', '<a href="tel:+380">click</a>'],
      ['an app of the phone', '<a href="pletyvo://me">click</a>'],
      ['no scheme', '<a href="//evil.example/">click</a>'],
      ['a path', '<a href="/me">click</a>'],
      ['another attribute', '<a xlink:href="https://evil.example" data-href="https://evil.example">click</a>'],
      ['nothing', '<a>click</a>'],
    ])('a link to %s, keeping its words', (_name, html) => {
      expect(parsePost(html)).toEqual([[{ text: 'click' }]])
    })
  })

  it('reads a link however its tag is written', () => {
    const link = [[{ text: 'ok', href: 'https://ok.example/?a=1&b=2' }]]
    for (const html of [
      '<a href="https://ok.example/?a=1&amp;b=2">ok</a>',
      "<A class='x' HREF = 'https://ok.example/?a=1&amp;b=2' >ok</A >",
      '<a title="x>y" href=https://ok.example/?a=1&amp;b=2>ok</a>',
      '<a disabled href="https://ok.example/?a=1&amp;b=2" href="https://evil.example">ok</a>',
      '<a/href="https://ok.example/?a=1&amp;b=2"/>ok</a>',
      '<a href=" https://ok.example/?a=1&amp;b=2 ">ok</a>',
    ])
      expect(parsePost(html)).toEqual(link)
  })

  it('ends a link where the next one begins, and at its end only', () => {
    expect(shown('<p><a href="https://a.example">a <a href="https://b.example">b</a> c</a> d</p>')).toBe(
      '[a ](https://a.example)[b](https://b.example) c d',
    )
    expect(shown('<p><a href="https://a.example">a<br>b</p><p>c</a>d</p>')).toBe(
      '[a](https://a.example)\n[b](https://a.example)\n¶\n[c](https://a.example)d',
    )
  })

  it('keeps direction marks inside their piece', () => {
    // An override (U+202E) left open would turn round the address after it.
    expect(parsePost('<p>a\u202Eb <a href="https://a.example">\u2067\u202Bc</a> d</p>')).toEqual([
      [
        { text: 'a\u202Eb \u202C' },
        { text: '\u2067\u202Bc\u202C\u2069', href: 'https://a.example' },
        { text: ' d' },
      ],
    ])
    expect(shown('<p>\u2066a\u2069 \u202Ab\u202C</p>')).toBe('\u2066a\u2069 \u202Ab\u202C')
  })

  it('reads a word of 10,000 letters whole', () => {
    const word = 'щ'.repeat(10_000)
    expect(parsePost(`<p>${word}</p>`)).toEqual([[{ text: word }]])
  })

  it.each([
    ['words', '<p>слово &amp; <a href="https://a.example/b">https://a.example/b</a><br></p>'],
    ['<', '<'],
    ['open tags', '<a '],
    ['links nobody closes', '<a href="https://a.example">'],
    ['quotes nobody closes', '<a href="'],
    ['comments nobody closes', '<!--'],
    ['drawings nobody closes', '<svg>'],
    ['drawings closed at the end', '<svg></math>'],
    ['ends without a beginning', '</p></a></svg>'],
    ['ampersands', '&#'],
    ['spaces', ' '],
    ['breaks', '<br>'],
    ['direction marks', '\u202E'],
  ])('reads 100 KB in under 50 ms: %s', (_name, part) => {
    const html = part.repeat(Math.ceil(100_000 / part.length))
    parsePost(html)
    const start = performance.now()
    parsePost(html)
    postSource(html)
    postPlainText(html)
    expect(performance.now() - start).toBeLessThan(3 * 50)
  })
})

describe('postPlainText', () => {
  it('keeps paragraphs and line breaks as lines, and links as their text', () => {
    expect(
      postPlainText('<p>Сесія 14 у неділю.<br>О 17:00.</p><p>Деталі: <a href="https://x.test">тут</a></p>'),
    ).toBe('Сесія 14 у неділю.\nО 17:00.\nДеталі: тут')
  })

  it('keeps text outside paragraphs, each part on its own line', () => {
    expect(postPlainText('Вступ<p>Суть</p>Кінець')).toBe('Вступ\nСуть\nКінець')
    expect(postPlainText('<p>Перший</p>\n<p>Другий</p>')).toBe('Перший\nДругий')
  })

  it('drops markup, and scripts with their code', () => {
    expect(postPlainText('<img src=x onerror="alert(1)"><b>жирно</b> <script>alert(1)</script>')).toBe('жирно')
  })
})

describe('postSource', () => {
  it('gives back the words a post was written with', () => {
    expect(
      postSource(
        '<p>One &lt;b&gt;<br>two <a href="https://example.org/a?b=1&amp;c=2">https://example.org/a?b=1&amp;c=2</a></p><p>Three</p>',
      ),
    ).toBe('One <b>\ntwo https://example.org/a?b=1&c=2\n\nThree')
  })

  it('keeps the spaces they were written with', () => {
    expect(postSource('<p>a  b<br>  c</p>')).toBe('a  b\n  c')
  })
})
