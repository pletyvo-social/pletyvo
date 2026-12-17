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
// A link to anything but http(s) stays as it was typed.
md.validateLink = (url) => /^https?:\/\//i.test(url)

// Its own instance: the hook below doesn't apply to any other use.
const purify = DOMPurify(window)

// Every link opens apart from the app and passes nothing on.
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'A') return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'nofollow noopener noreferrer ugc')
})

const ALLOWED_TAGS = ['p', 'br', 'strong', 'em', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a']

/** `text` as HTML that holds only the tags above and http(s) links. */
export function messageHtml(text: string): string {
  return purify.sanitize(md.render(text), {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ['href', 'start'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
    // A list's first number: otherwise held to the address pattern above, and dropped.
    ADD_URI_SAFE_ATTR: ['start'],
  })
}

/** Where a line ends in the plain text: after these, and at a line break. */
const BLOCKS = 'p, li, pre, blockquote'

/**
 * `text` without its Markdown, for one line of a list (the newest message
 * in a conversation): each paragraph, item or line on a line of its own.
 */
export function messagePlainText(text: string): string {
  const root = document.createElement('div')
  root.innerHTML = messageHtml(text)
  for (const br of root.querySelectorAll('br')) br.replaceWith('\n')
  for (const block of root.querySelectorAll(BLOCKS)) block.after('\n')
  const plain = (root.textContent ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
  // A lone `-` or `>` is Markdown that shows nothing: then the text as typed.
  return plain || text.trim()
}
