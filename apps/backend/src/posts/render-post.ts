import { z } from 'zod';

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

/** Something that looks like a web address; `webUrl` decides whether it is one. */
const URL_CANDIDATE = /https?:\/\/[^\s<>"']+/g;
/** Punctuation that ends a sentence rather than the address. */
const TRAILING_PUNCTUATION = /[.,!?:;)\]}»]+$/;
const webUrl = z.url({ protocol: /^https?$/ });

function linkify(line: string): string {
  let html = '';
  let rest = 0;
  for (const match of line.matchAll(URL_CANDIDATE)) {
    const candidate = match[0];
    const url = candidate.replace(TRAILING_PUNCTUATION, '');
    html += escapeHtml(line.slice(rest, match.index));
    html += webUrl.safeParse(url).success
      ? `<a href="${escapeHtml(url)}" rel="nofollow noopener noreferrer ugc" target="_blank">${escapeHtml(url)}</a>`
      : escapeHtml(url);
    rest = match.index + url.length;
  }
  return html + escapeHtml(line.slice(rest));
}

/**
 * HTML for a post written as plain text (already normalized): every
 * character escaped, paragraphs at blank lines, `<br>` at line breaks, and
 * http(s) addresses as links. Nothing the author typed becomes markup, so
 * the result is safe to show and to send to other servers.
 */
export function renderPlainText(text: string): string {
  return text
    .split(/\n{2,}/)
    .map(
      (paragraph) =>
        `<p>${paragraph.split('\n').map(linkify).join('<br>')}</p>`,
    )
    .join('');
}
