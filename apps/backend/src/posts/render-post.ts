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
const TRAILING_PUNCTUATION = new Set('.,!?:;)]}»');
/** Bracket pairs an address may contain: `/wiki/Function_(mathematics)`. */
const BRACKETS = ['()', '[]', '{}'];
const webUrl = z.url({ protocol: /^https?$/ });

/**
 * `candidate` without the punctuation of the sentence around it. A closing
 * bracket stays when the address opened it. Linear in the candidate's length
 * (a regex anchored at the end rescans long runs of dots for every start).
 */
function trimSentencePunctuation(candidate: string): string {
  // Per closing bracket: how many more of it there are than of its opening one.
  const unmatched = new Map<string, number>();
  for (const [open, close] of BRACKETS) {
    let count = 0;
    for (const char of candidate) {
      if (char === close) count += 1;
      else if (char === open) count -= 1;
    }
    unmatched.set(close, count);
  }
  let end = candidate.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(candidate[end - 1])) {
    const count = unmatched.get(candidate[end - 1]);
    if (count !== undefined) {
      if (count <= 0) break; // the address opened it
      unmatched.set(candidate[end - 1], count - 1);
    }
    end -= 1;
  }
  return candidate.slice(0, end);
}

function linkify(line: string): string {
  let html = '';
  let rest = 0;
  for (const match of line.matchAll(URL_CANDIDATE)) {
    const candidate = match[0];
    const url = trimSentencePunctuation(candidate);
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
