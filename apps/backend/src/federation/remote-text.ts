import { normalizePlainText } from '../common/plain-text.js';

/** Elements whose text is never shown: dropped with all that is inside them. */
const HIDDEN = new Set(['script', 'style']);

/** Elements that stand as paragraphs of their own. */
const BLOCKS = new Set([
  'p',
  'div',
  'li',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'pre',
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]{2,4}));/g;

/**
 * The plain text of HTML another server sent (a post, a comment, a friend
 * request's words), as our renderer takes it (`renderPlainText`): the text
 * of every element but scripts and styles, a line break for each `<br>`, a
 * paragraph for each block (`p`, `div`, `li`, `blockquote`, `h1`-`h6`,
 * `pre`), whitespace read as a browser reads it, the common entities
 * decoded, then `normalizePlainText()`. Links come out as their text, which
 * is the address itself in Mastodon's posts (split across hidden `<span>`s
 * there), so the renderer links it again.
 *
 * At most `max` characters (UTF-16 code units, what our schemas count), an
 * ellipsis included when it is cut, so the text passes the schema of the
 * field it goes into; a character is never cut in two. One pass over the
 * HTML, whatever it holds: unclosed tags, comments or scripts end it.
 */
export function htmlToPlainText(html: string, max: number): string {
  return cutPlainText(
    normalizePlainText(textOf(html), { multiline: true }),
    max,
  );
}

function textOf(html: string): string {
  let out = '';
  let pre = 0;
  let at = 0;

  const text = (raw: string) => {
    if (!raw) return;
    let value = raw;
    if (pre === 0) {
      value = value.replace(/[ \t\n\r\f]+/g, ' ');
      // A space at the start of a line doesn't show.
      if (value.startsWith(' ') && (out === '' || out.endsWith('\n')))
        value = value.slice(1);
    }
    out += decodeEntities(value);
  };

  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open === -1) {
      text(html.slice(at));
      break;
    }
    text(html.slice(at, open));
    const next = html[open + 1] ?? '';

    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    if (next === '!' || next === '?') {
      // A doctype, CDATA or processing instruction: nothing to show.
      const end = html.indexOf('>', open + 2);
      if (end === -1) break;
      at = end + 1;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(
      html.slice(open, open + 64),
    );
    if (!tag) {
      // `a < b`: a `<` that starts no tag is text.
      text('<');
      at = open + 1;
      continue;
    }
    const end = tagEnd(html, open + tag[0].length);
    if (end === -1) break;
    at = end + 1;
    const closing = tag[1] === '/';
    const name = tag[2].toLowerCase();

    if (!closing && HIDDEN.has(name)) {
      const close = endTagOf(html, name, at);
      if (close === -1) break;
      const closeEnd = html.indexOf('>', close);
      if (closeEnd === -1) break;
      at = closeEnd + 1;
      continue;
    }
    if (name === 'br') {
      out += '\n';
    } else if (BLOCKS.has(name)) {
      // Both ends: a paragraph whose end tag is left out, as HTML allows for
      // `p` and `li`, still stands apart. normalizePlainText() keeps one
      // blank line of the several this makes.
      out += '\n\n';
      if (name === 'pre') pre = Math.max(0, pre + (closing ? -1 : 1));
    }
  }
  return out;
}

/**
 * Where the end tag of `name` starts, from `from` on: whatever its case, and
 * only when the name ends there (`</scriptfoo>` is another tag). Matched in
 * `html` itself, as lower-casing it could change its length and so the
 * places in it. -1 when there is none.
 */
function endTagOf(html: string, name: string, from: number): number {
  const end = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
  end.lastIndex = from;
  return end.exec(html)?.index ?? -1;
}

/**
 * Where the tag whose attributes start at `from` ends: its `>`, skipping
 * quoted attribute values (`title="1 > 0"`). -1 when it never ends.
 */
function tagEnd(html: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < html.length; i += 1) {
    const char = html[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '>') {
      return i;
    } else if (char === '=') {
      let j = i + 1;
      while (j < html.length && /\s/.test(html[j])) j += 1;
      if (html[j] === '"' || html[j] === "'") {
        quote = html[j];
        i = j;
      }
    }
  }
  return -1;
}

/** `&amp;`, `&#1054;`, `&#x1F600;`; any other entity stays as it is. */
function decodeEntities(text: string): string {
  return text.replace(
    ENTITY,
    (entity, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return NAMED_ENTITIES[name] ?? entity;
      const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
      const scalar =
        code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) && code > 0;
      return scalar ? String.fromCodePoint(code) : entity;
    },
  );
}

/**
 * Plain text of at most `max` characters, as `htmlToPlainText()` cuts it:
 * an ellipsis at the end when it is cut, never a character cut in two.
 */
export function cutPlainText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  // Not between the two halves of a character outside the BMP (an emoji).
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}
