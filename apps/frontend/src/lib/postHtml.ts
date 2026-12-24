import DOMPurify from 'dompurify'

/*
 * A post's `content` is HTML the server made (apps/backend/src/posts/
 * render-post.ts): escaped text in <p> and <br>, and http(s) links. Cleaned
 * again here, so a post that ever reaches the app without that rendering
 * (one from another server, say) can't run script or style the page.
 */

// Its own instance: the hook below doesn't apply to any other use.
const purify = DOMPurify(window)

// Every link opens apart from the app and passes nothing on, whatever it came with.
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'A') return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'nofollow noopener noreferrer ugc')
})

/** `content` with only paragraphs, line breaks and http(s) links left. */
export function cleanPostHtml(content: string): string {
  return purify.sanitize(content, {
    ALLOWED_TAGS: ['p', 'br', 'a'],
    ALLOWED_ATTR: ['href'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
  })
}

/**
 * The words `content` was made from, to edit them: a blank line between
 * paragraphs, line breaks kept, links as their addresses.
 */
export function postSource(content: string): string {
  const root = document.createElement('div')
  root.innerHTML = cleanPostHtml(content)
  for (const br of root.querySelectorAll('br')) br.replaceWith('\n')
  for (const a of root.querySelectorAll('a')) a.replaceWith(a.getAttribute('href') ?? a.textContent ?? '')
  for (const p of root.querySelectorAll('p')) p.after('\n\n')
  return (root.textContent ?? '').trim()
}

/** Marks where a paragraph begins or ends, until the edges become line breaks (U+2029). */
const PARAGRAPH_EDGE = '\u2029'

/**
 * `content` as plain text, for where HTML has no place (the photo viewer's
 * caption): one line per paragraph or line break, links as their text.
 */
export function postPlainText(content: string): string {
  const root = document.createElement('div')
  root.innerHTML = purify.sanitize(content, { ALLOWED_TAGS: ['p', 'br'], ALLOWED_ATTR: [], KEEP_CONTENT: true })
  for (const br of root.querySelectorAll('br')) br.replaceWith('\n')
  // A paragraph starts and ends a line, and so does the text around it: none of it is lost.
  for (const p of root.querySelectorAll('p')) {
    p.before(PARAGRAPH_EDGE)
    p.after(PARAGRAPH_EDGE)
  }
  return (root.textContent ?? '').replace(/\s*\u2029[\u2029\s]*/g, '\n').trim()
}
