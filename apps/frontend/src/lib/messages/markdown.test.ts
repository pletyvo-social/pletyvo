import { describe, expect, it, vi } from 'vitest'
import { messageHtml, messagePlainText } from './markdown'

const REL = 'nofollow noopener noreferrer ugc'

describe('messageHtml', () => {
  it('renders bold, italic, strikethrough and inline code', () => {
    expect(messageHtml('**b** *i* _i_ ~~s~~ `c`').trim()).toBe(
      '<p><strong>b</strong> <em>i</em> <em>i</em> <s>s</s> <code>c</code></p>',
    )
  })

  it('keeps an escaped marker as text', () => {
    const html = messageHtml('\\*not italic\\*')
    expect(html).toContain('*not italic*')
    expect(html).not.toContain('<em>')
  })

  it('keeps line breaks as typed', () => {
    expect(messageHtml('one\ntwo')).toContain('one<br>')
  })

  it('renders a fenced code block with its text escaped', () => {
    expect(messageHtml('```\nx < y\n```')).toContain('<pre><code>x &lt; y\n</code></pre>')
  })

  it('renders quotes and lists', () => {
    expect(messageHtml('> quoted')).toContain('<blockquote>')
    expect(messageHtml('- a\n- b')).toContain('<ul>')
    expect(messageHtml('3. c')).toContain('<ol start="3">')
  })

  it('makes a link of http(s) that opens apart and passes nothing on', () => {
    const html = messageHtml('[site](https://example.org/x "t")')
    expect(html).toContain('href="https://example.org/x"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain(`rel="${REL}"`)
    expect(html).not.toContain('title=')
  })

  it('links a bare address that names its scheme', () => {
    expect(messageHtml('see https://example.org/a?b=1')).toContain('href="https://example.org/a?b=1"')
    // A file name like readme.md would pass for a domain (.md is a country's).
    expect(messageHtml('see readme.md or example.org')).not.toContain('<a')
  })

  it('links a host in another script by its punycode', () => {
    expect(messageHtml('https://приклад.укр')).toContain('href="https://xn--80aikifvh.xn--j1amh"')
  })

  it('shortens the text of a long bare address, not where it leads', () => {
    const long = 'https://example.org/verylong/link/f3iof3o4nfiu43fi34' + 'x'.repeat(60)
    const box = document.createElement('div')
    box.innerHTML = messageHtml(`see ${long}`)
    const link = box.querySelector('a')!
    expect(link.getAttribute('href')).toBe(long)
    // Its first 50 characters, then an ellipsis.
    expect(link.textContent).toBe('https://example.org/verylong/link/f3iof3o4nfiu43fi…')
  })

  it('keeps a short bare address, and the text of a written link, whole', () => {
    const box = document.createElement('div')
    box.innerHTML = messageHtml(`https://example.org/a and [${'t'.repeat(70)}](https://example.org/${'x'.repeat(70)})`)
    const [short, written] = box.querySelectorAll('a')
    expect(short.textContent).toBe('https://example.org/a')
    expect(written.textContent).toBe('t'.repeat(70))
  })

  it('keeps the part after # of an address, bare or written', () => {
    const box = document.createElement('div')
    box.innerHTML = messageHtml('see https://example.org/a#12ej98431. Or [this](https://example.org/b?x=1#part-2)')
    const [bare, written] = box.querySelectorAll('a')
    expect(bare.getAttribute('href')).toBe('https://example.org/a#12ej98431')
    expect(bare.textContent).toBe('https://example.org/a#12ej98431')
    expect(written.getAttribute('href')).toBe('https://example.org/b?x=1#part-2')
  })

  it('keeps the part after # of a long address it shortens', () => {
    const long = `https://example.org/${'p'.repeat(60)}#12ej98431`
    const box = document.createElement('div')
    box.innerHTML = messageHtml(long)
    expect(box.querySelector('a')!.getAttribute('href')).toBe(long)
  })

  it('makes no link of anything but http(s)', () => {
    expect(messageHtml('mail me@example.org')).not.toContain('<a')
    expect(messageHtml('[x](javascript:alert(1))')).not.toContain('<a')
    expect(messageHtml('[x](mailto:a@b.c)')).not.toContain('<a')
    expect(messageHtml('[x](data:text/html,hi)')).not.toContain('<a')
  })

  it('makes no link of an address that does not parse', () => {
    expect(messageHtml('[x](https://)')).not.toContain('<a')
    expect(messageHtml('[x](https://\\evil.example)')).not.toContain('<a')
  })

  it('keeps a message that is Markdown showing nothing as typed', () => {
    for (const text of ['-', '+', '*', '>', '1.']) {
      const box = document.createElement('div')
      box.innerHTML = messageHtml(text)
      expect(box.textContent?.trim(), text).toBe(text)
    }
  })

  it('leaves headings, images, tables and HTML as text', () => {
    expect(messageHtml('# Title').trim()).toBe('<p># Title</p>')
    expect(messageHtml('![p](https://example.org/p.png)')).not.toContain('<img')
    expect(messageHtml('<b>x</b>')).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(messageHtml('<img src=x onerror=alert(1)>')).not.toContain('<img')
    expect(messageHtml('| a | b |\n|---|---|\n| 1 | 2 |')).not.toContain('<table')
  })
})

describe('messagePlainText', () => {
  it('drops the markers and keeps the words, one block per line', () => {
    expect(messagePlainText('**Hi** [there](https://example.org)\n> q')).toBe('Hi there\nq')
    expect(messagePlainText('- a\n- b')).toBe('a\nb')
  })

  it('keeps line breaks and code as typed', () => {
    expect(messagePlainText('one\ntwo')).toBe('one\ntwo')
    expect(messagePlainText('```\nx < y\n```')).toBe('x < y')
  })

  it('keeps a text that renders to nothing as typed', () => {
    expect(messagePlainText('-')).toBe('-')
    expect(messagePlainText('> ')).toBe('>')
  })

  it('reads the same text only once', () => {
    messagePlainText('**read once**')
    const made = vi.spyOn(document, 'createElement')
    expect(messagePlainText('**read once**')).toBe('read once')
    expect(made).not.toHaveBeenCalled()
    made.mockRestore()
  })

  it('is empty for an empty text', () => {
    expect(messagePlainText('   ')).toBe('')
  })
})
