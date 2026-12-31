import { parsePost, type PostParagraph, postPlainText, postSource } from '@pletyvo/core/postText'
import { describe, expect, it } from 'vitest'
import * as web from './postHtml'

/*
 * The phone app has no page, so @pletyvo/core reads posts by itself. Here,
 * where there is a browser's parser, both read the same posts.
 */

/** The same numbers in every run (mulberry32). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['Привіт', 'слово', "м'яч", '<b>', '1 < 2', 'a & b', '&amp;', '"так"', '😀', '👨‍👩‍👧', '…', 'x>y', '&lt;', '#1;', 'nbsp;']
const ADDRESSES = ['https://example.org/a?b=1&c=2', 'http://localhost:5111/p/1', 'https://кордон.укр/х', "https://a.example/it's_(1)"]

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const linked = (address: string, text = address) =>
  `<a href="${escape(address)}" rel="nofollow noopener noreferrer ugc" target="_blank">${escape(text)}</a>`

type Post = (next: () => number) => string

/** Paragraphs of lines of what `word` makes, as the server lays them out (apps/backend/src/posts/render-post.ts). */
function postOf(next: () => number, word: () => string): string {
  const some = (most: number, make: () => string) => Array.from({ length: 1 + Math.floor(next() * most) }, make)
  const line = () => some(8, word).join(next() < 0.1 ? '  ' : ' ')
  return some(4, () => `<p>${some(3, line).join('<br>')}</p>`).join('')
}

const serverPost: Post = (next) => {
  const pick = <T,>(from: T[]) => from[Math.floor(next() * from.length)]
  return postOf(next, () => (next() < 0.15 ? linked(pick(ADDRESSES)) : escape(pick(WORDS))))
}

/** Markup that no server of ours makes. */
const ODD = [
  '<script>alert(1)</script>',
  '<style>p { color: red }</style>',
  '<img src=x onerror="alert(1)">',
  '<!-- <p>hidden</p> -->',
  '<b>жирно</b>',
  '<span title="a > b">',
  '</i>',
  '<svg><text>x</text></svg>',
  '<iframe src="https://evil.example"></iframe>',
  '<a href="javascript:alert(1)">код</a>',
  '<a href=https://plain.example>без лапок</a>',
  '<a href="https://one.example">один <a href="https://two.example">два</a> три',
  '<a>нікуди</a>',
  '</a>',
  '<p>',
  '</p>',
  '<br/>',
  '<BR>',
  '<',
  '&nbsp;',
  '&#1111;',
]

const oddPost: Post = (next) => {
  const pick = <T,>(from: T[]) => from[Math.floor(next() * from.length)]
  return postOf(next, () => (next() < 0.4 ? pick(ODD) : next() < 0.15 ? linked(pick(ADDRESSES)) : escape(pick(WORDS))))
}

/** Without the spaces that a browser may join; one that doesn't break stays. */
const lettersOf = (text: string) => [...text.replace(/[ \t\n\r\f]/g, '')]

/** Every character that shows, with the link it is in; paragraphs and breaks as marks. */
function characters(paragraphs: PostParagraph[]): string[] {
  return paragraphs.flatMap((pieces) => [
    '¶',
    ...pieces.flatMap((piece) =>
      piece === 'break' ? ['↵'] : lettersOf(piece.text).map((char) => char + (piece.href ?? '')),
    ),
  ])
}

/** The same, out of what the web app puts on the page. */
function charactersOnPage(html: string): string[] {
  const root = document.createElement('div')
  root.innerHTML = web.cleanPostHtml(html)
  const blocks: string[][] = [[]]
  const visit = (node: Node, href: string) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) blocks.at(-1)!.push(...lettersOf(child.data).map((char) => char + href))
      else if (child instanceof HTMLBRElement) blocks.at(-1)!.push('↵')
      else {
        if (child instanceof HTMLParagraphElement) blocks.push([])
        visit(child, child instanceof HTMLAnchorElement ? (child.getAttribute('href') ?? '') : href)
        if (child instanceof HTMLParagraphElement) blocks.push([])
      }
    }
  }
  visit(root, '')
  return blocks
    .map((block) => (block.at(-1) === '↵' ? block.slice(0, -1) : block))
    .filter((block) => block.some((char) => char !== '↵'))
    .flatMap((block) => ['¶', ...block])
}

describe.each([
  ['the server', serverPost],
  ['someone else', oddPost],
])('100 posts made by %s', (_name, make) => {
  const next = random(1111)
  const posts = Array.from({ length: 100 }, () => make(next))

  it('show the same words and links on the phone', () => {
    for (const post of posts) expect(characters(parsePost(post)), post).toEqual(charactersOnPage(post))
  })

  it('are edited and captioned with the same words', () => {
    for (const post of posts) {
      expect(postSource(post), post).toBe(web.postSource(post))
      expect(postPlainText(post), post).toBe(web.postPlainText(post))
    }
  })
})
