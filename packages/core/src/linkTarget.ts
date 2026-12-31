/*
 * Where a link leads. A browser shows the address of a link before one
 * follows it; an app has to say it itself when the link's own words could
 * mislead.
 */

export type LinkTarget = {
  /** The address as a browser reads it, without a name and password: look-alike letters in the site's name as `xn--…`. */
  address: string
  /** Its site: `example.org`. */
  host: string
  /** Both as people read them, `https://кордон.укр/карта`: letters in their own script, unless those in the site's name may pass for others. */
  shown: { host: string; address: string }
  /** Its words name another site, or letters in it look like others: show the address and ask before opening it. */
  ask: boolean
}

const WEB = /^https?:\/\//i
const DIRECTION_MARKS = /[\u202A-\u202E\u2066-\u2069]/
const isAscii = (text: string) => !/[^\0-\x7F]/.test(text)

/** The site in a typed address, as it was typed: `кордон.укр` of `https://user@кордон.укр:80/a`. */
function typedHost(href: string): string {
  const authority = href.replace(WEB, '').split(/[\\/?#]/, 1)[0]
  const host = authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d*$/, '')
  try {
    return decodeURIComponent(host)
  } catch {
    return host
  }
}

/**
 * Whether letters in a site's name may pass for others: letters of another
 * alphabet in a name with a Latin ending (`bаnk.com` with a Cyrillic а), or
 * two alphabets in one word. `кордон.укр` is neither.
 */
function looksLikeAnother(host: string): boolean {
  const labels = host.normalize('NFKC').split('.')
  if (labels.every(isAscii)) return false
  return isAscii(labels.at(-1) ?? '') || labels.some((label) => /[a-z]/i.test(label) && !isAscii(label))
}

/** A site's name in its own script, when that is how it was typed and its letters pass for no others. */
function shownHost(typed: string, { host, hostname, port }: URL): string {
  const own = typed.normalize('NFKC').toLowerCase()
  if (looksLikeAnother(own)) return host
  try {
    return new URL(`http://${own}`).hostname === hostname ? own + (port && `:${port}`) : host
  } catch {
    return host
  }
}

/** The rest of an address with its letters as such: `/карта`. All else stays as it is: a blank, a slash, a mark that can't be seen. */
const withLetters = (rest: string) =>
  rest.replace(/(?:%[89A-F][\dA-F])+/gi, (bytes) => {
    try {
      const text = decodeURIComponent(bytes)
      return /^[\p{L}\p{M}\p{N}]+$/u.test(text) ? text : bytes
    } catch {
      return bytes
    }
  })

const siteOf = (host: string) => host.replace(/^www\./, '')

/** The site a name leads to (`xn--…` for letters that aren't Latin), or null when it is no site's name. */
function siteNamed(name: string): string | null {
  try {
    return siteOf(new URL(`http://${name}`).hostname)
  } catch {
    return null
  }
}

/** The sites that `text` names: in addresses, and in words such as `bank.example`. */
function* sitesIn(text: string): Generator<string> {
  for (const word of text.replace(/\p{Cf}/gu, '').split(/\s+/)) {
    const scheme = word.indexOf('://')
    const authority = word.slice(scheme === -1 ? 0 : scheme + 3).split(/[\\/?#]/, 1)[0]
    // `https://bank.example@evil.example` names two.
    for (const [name] of authority.matchAll(/[\p{L}\p{M}\p{N}_.-]+/gu)) {
      const labels = name.split('.').filter(Boolean)
      if (labels.length < 2 || !/^\p{L}[\p{L}\p{M}\p{N}-]+$/u.test(labels.at(-1)!)) continue
      const site = siteNamed(labels.join('.'))
      if (site) yield site
    }
  }
}

/** Where the link `href` with the words `text` leads; null when no browser opens it. */
export function linkTarget(text: string, href: string): LinkTarget | null {
  if (!WEB.test(href)) return null
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  const site = siteOf(url.hostname)
  const typed = typedHost(href)
  const rest = url.pathname + url.search + url.hash
  const host = shownHost(typed, url)
  const namesAnother = () => {
    for (const named of sitesIn(text)) if (named !== site) return true
    return false
  }
  return {
    address: `${url.protocol}//${url.host}${rest}`,
    host: url.host,
    shown: { host, address: `${url.protocol}//${host}${withLetters(rest)}` },
    ask:
      url.username !== '' ||
      url.password !== '' ||
      looksLikeAnother(typed) ||
      DIRECTION_MARKS.test(text) ||
      namesAnother(),
  }
}
