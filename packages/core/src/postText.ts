/*
 * A post's `content` is HTML the server made (apps/backend/src/posts/
 * render-post.ts): escaped text in <p> and <br>, and http(s) links. An app
 * with no page has nothing to show HTML with, so the text is read out of it
 * here. Whatever else is in it is dropped, as the web app's cleaning does
 * (lib/postHtml.ts): nothing but words, line breaks and http(s) addresses
 * comes out. One pass over the text, however it is broken.
 */

/** A run of words, a link when it has an `href` (always http or https), or a line break. */
export type PostPiece = { text: string; href?: string } | 'break'
export type PostParagraph = PostPiece[]

type Reader = {
  text: (text: string) => void
  br: () => void
  /** A link begins; null when it ends, or leads nowhere we go. */
  link: (href: string | null) => void
  /** `<p>` and `</p>`. */
  paragraph: (edge: 'start' | 'end') => void
}

/** Elements dropped with all that is in them; the others leave their words. */
const RAW = ['script', 'style', 'iframe', 'noembed', 'noframes', 'title', 'xmp', 'plaintext']
const NESTED = ['svg', 'math', 'template', 'video', 'audio', 'noscript', 'head']
const tagsOf = (name: string) => new RegExp(`<(/?)${name}(?=[\\s/>])[^>]*>?`, 'gi')
const DROPPED = new Map([...RAW, ...NESTED].map((name) => [name, tagsOf(name)]))

const COMMENT = /<!--(?:-?>|[^]*?(?:--!?>|$))/y
const TAG = /<(\/?)([a-z][^\s/>]*)/iy
const ATTRIBUTE = /[\s/]*(?:([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]*)))?)?/y

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(text)
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0' }
const ENTITY = /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-z]{2,4}));/g

/** The characters that entities stand for: the five our server escapes, spaces that don't break, and numbers. */
function decode(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(ENTITY, (entity, decimal?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? entity
    const code = hex ? parseInt(hex, 16) : Number(decimal)
    const isCharacter = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
    return isCharacter ? String.fromCodePoint(code) : '\uFFFD'
  })
}

/** Where the element `name` ends whose content begins at `from`: the end of `html` when nothing closes it. */
function afterElement(html: string, name: string, from: number): number {
  const tags = DROPPED.get(name)!
  let depth = 1
  for (let tag = matchAt(tags, html, from); tag; tag = tags.exec(html)) {
    if (tag[1]) depth -= 1
    else if (!RAW.includes(name)) depth += 1
    if (depth === 0) return tags.lastIndex
  }
  return html.length
}

function read(html: string, reader: Reader): void {
  let at = 0
  while (at < html.length) {
    const open = html.indexOf('<', at)
    const words = html.slice(at, open === -1 ? undefined : open)
    if (words) reader.text(decode(words))
    if (open === -1) return

    if (matchAt(COMMENT, html, open)) {
      at = COMMENT.lastIndex
      continue
    }
    const tag = matchAt(TAG, html, open)
    if (!tag) {
      // `a < b` is text; a doctype, an instruction or a closing tag without a name shows nothing.
      if (/[!?/]/.test(html[open + 1] ?? '')) {
        const end = html.indexOf('>', open)
        if (end === -1) return
        at = end + 1
      } else {
        reader.text('<')
        at = open + 1
      }
      continue
    }

    let href: string | undefined
    for (let part = matchAt(ATTRIBUTE, html, TAG.lastIndex); part?.[1]; part = ATTRIBUTE.exec(html))
      if (part[1].toLowerCase() === 'href') href ??= part[2] ?? part[3] ?? part[4] ?? ''
    // Nobody closed the tag: a browser shows nothing of it, nor of what follows.
    if (html[ATTRIBUTE.lastIndex] !== '>') return
    at = ATTRIBUTE.lastIndex + 1

    const name = tag[2].toLowerCase()
    const closes = tag[1] === '/'
    if (name === 'p') reader.paragraph(closes ? 'end' : 'start')
    else if (name === 'br') reader.br()
    else if (name === 'a') {
      const address = closes ? '' : decode(href ?? '').trim()
      reader.link(/^https?:\/\//i.test(address) ? address : null)
    } else if (!closes && DROPPED.has(name)) at = afterElement(html, name, at)
  }
}

const DIRECTION_MARKS = /[\u202A-\u202E\u2066-\u2069]/g
const END_OF_EMBEDDING = '\u202C'
const END_OF_ISOLATE = '\u2069'

/** `text` with every direction mark closed that it opens: it can't turn round what stands after it. */
export function closeDirectionMarks(text: string): string {
  const open: string[] = []
  let isolates = 0
  for (const [mark] of text.matchAll(DIRECTION_MARKS)) {
    if (mark === END_OF_EMBEDDING) {
      if (open.at(-1) === END_OF_EMBEDDING) open.pop()
    } else if (mark === END_OF_ISOLATE) {
      // Ends what was opened inside it, too.
      if (isolates > 0) {
        open.length = open.lastIndexOf(END_OF_ISOLATE)
        isolates -= 1
      }
    } else if (mark > '\u202E') {
      open.push(END_OF_ISOLATE)
      isolates += 1
    } else open.push(END_OF_EMBEDDING)
  }
  return open.length > 0 ? text + open.reverse().join('') : text
}

/**
 * The paragraphs of a post's or a comment's `content`, to show them: spaces
 * as a browser shows them (one of several, none at the ends of a line), no
 * empty paragraphs.
 */
export function parsePost(content: string): PostParagraph[] {
  const paragraphs: PostParagraph[] = []
  let pieces: PostPiece[] = []
  let href: string | null = null

  /** Drops the space that a line ends with; there is one at most. */
  function endLine() {
    const last = pieces.at(-1)
    if (!last || last === 'break' || !last.text.endsWith(' ')) return
    last.text = last.text.slice(0, -1)
    if (!last.text) pieces.pop()
  }

  function endParagraph() {
    endLine()
    // The last break of a paragraph makes no line.
    if (pieces.at(-1) === 'break') pieces.pop()
    if (pieces.some((piece) => piece !== 'break'))
      paragraphs.push(
        pieces.map((piece) => (piece === 'break' ? piece : { ...piece, text: closeDirectionMarks(piece.text) })),
      )
    pieces = []
  }

  read(content, {
    text(raw) {
      let text = raw.replace(/[ \t\n\r\f]+/g, ' ')
      const last = pieces.at(-1)
      if (text.startsWith(' ') && (!last || last === 'break' || last.text.endsWith(' '))) text = text.slice(1)
      if (!text) return
      if (last && last !== 'break' && last.href === (href ?? undefined)) last.text += text
      else pieces.push(href === null ? { text } : { text, href })
    },
    br() {
      endLine()
      pieces.push('break')
    },
    link(to) {
      href = to
    },
    paragraph: endParagraph,
  })
  endParagraph()
  return paragraphs
}

/**
 * The words `content` was made from, to edit them: a blank line between
 * paragraphs, line breaks and spaces kept, links as their addresses.
 */
export function postSource(content: string): string {
  let source = ''
  let inLink = false
  let inParagraph = false
  read(content, {
    text(text) {
      if (!inLink) source += text
    },
    br() {
      if (!inLink) source += '\n'
    },
    link(href) {
      inLink = href !== null
      source += href ?? ''
    },
    paragraph(edge) {
      if (edge === 'end' || inParagraph) source += '\n\n'
      inParagraph = edge === 'start'
    },
  })
  return source.trim()
}

/** Marks where a paragraph begins or ends (U+2029). */
const PARAGRAPH_EDGE = '\u2029'

/**
 * `content` as plain text (the photo viewer's caption): one line per
 * paragraph or line break, links as their text.
 */
export function postPlainText(content: string): string {
  let text = ''
  read(content, {
    text(words) {
      text += words
    },
    br() {
      text += '\n'
    },
    link() {},
    paragraph() {
      text += PARAGRAPH_EDGE
    },
  })
  return text
    .split(PARAGRAPH_EDGE)
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n')
}
