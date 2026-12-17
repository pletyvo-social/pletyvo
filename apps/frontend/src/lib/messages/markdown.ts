import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'

/*
 * A message's text with basic Markdown: bold, italic, strikethrough, code,
 * code blocks, quotes, lists, links and bare addresses, line breaks as typed.
 *
 * Messages are end-to-end encrypted, so this runs only on the reader's
 * device and nothing upstream has cleaned the text. markdown-it starts from
 * its `zero` preset, where every rule is off: only the rules named below
 * ever run, and raw HTML stays text. Images are left out on purpose: a
 * remote picture would tell its host who read the message, and when.
 * DOMPurify then cleans the result again, with an allowlist of its own.
 */

const md = new MarkdownIt('zero', { html: false, breaks: true, linkify: true }).enable([
  'emphasis',
  'strikethrough',
  'backticks',
  'fence',
  'blockquote',
  'list',
  'link',
  'linkify',
  'newline',
  'escape',
])
// A bare address becomes a link only with its http(s):// (linkify's own default
// for a domain alone: readme.md would pass for one). Nor does an e-mail address.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false })
// A link to anything but http(s) stays as it was typed, and so does an address that doesn't parse (`https://`).
md.validateLink = (url) => {
  if (!/^https?:\/\//i.test(url)) return false
  try {
    return new URL(url).hostname !== ''
  } catch {
    return false
  }
}

/** How much of a bare address a bubble shows; the link, the dialog and Copy keep all of it. */
const LINK_TEXT_MAX = 50

// A long bare address shows its start and an ellipsis. A written link's text ([text](url)) stays as written.
md.core.ruler.push('shorten_bare_links', (state) => {
  for (const block of state.tokens) {
    const tokens = block.type === 'inline' ? (block.children ?? []) : []
    tokens.forEach((token, i) => {
      const text = tokens[i + 1]
      if (token.type !== 'link_open' || token.markup !== 'linkify' || text?.type !== 'text') return
      const chars = Array.from(text.content)
      if (chars.length > LINK_TEXT_MAX) text.content = `${chars.slice(0, LINK_TEXT_MAX).join('')}…`
    })
  }
})

// Its own instance: the hook below doesn't apply to any other use.
const purify = DOMPurify(window)

// Every link opens apart from the app and passes nothing on.
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'A') return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'nofollow noopener noreferrer ugc')
})

const ALLOWED_TAGS = ['p', 'br', 'strong', 'em', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a']

const clean = (html: string) =>
  purify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ['href', 'start'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
    // A list's first number: otherwise held to the address pattern above, and dropped.
    ADD_URI_SAFE_ATTR: ['start'],
  })

/** Whether `html` shows any text at all. */
function showsText(html: string): boolean {
  const probe = document.createElement('template')
  probe.innerHTML = html
  return (probe.content.textContent ?? '').trim() !== ''
}

/** `text` as HTML that holds only the tags above and http(s) links. */
export function messageHtml(text: string): string {
  const html = clean(md.render(text))
  if (showsText(html) || text.trim() === '') return html
  // A lone `-`, `>` or `1.` is Markdown that shows nothing: then the text as typed.
  return clean(`<p>${md.utils.escapeHtml(text.trim()).replace(/\n/g, '<br>')}</p>`)
}

/** Where a line ends in the plain text: after these, and at a line break. */
const BLOCKS = 'p, li, pre, blockquote'

/** Texts already read: the conversation list asks again for every row each time one preview changes. */
const plainTexts = new Map<string, string>()
const PLAIN_TEXTS_KEPT = 500

/**
 * `text` without its Markdown, for one line of a list (the newest message
 * in a conversation): each paragraph, item or line on a line of its own.
 */
export function messagePlainText(text: string): string {
  const known = plainTexts.get(text)
  if (known !== undefined) return known
  const plain = readPlainText(text)
  if (plainTexts.size >= PLAIN_TEXTS_KEPT) plainTexts.delete(plainTexts.keys().next().value!)
  plainTexts.set(text, plain)
  return plain
}

function readPlainText(text: string): string {
  const root = document.createElement('div')
  root.innerHTML = messageHtml(text)
  for (const br of root.querySelectorAll('br')) br.replaceWith('\n')
  for (const block of root.querySelectorAll(BLOCKS)) block.after('\n')
  return (root.textContent ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
}
