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
