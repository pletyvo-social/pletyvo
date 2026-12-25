import { Note, PUBLIC_COLLECTION } from '@fedify/vocab';
import { MAX_COMMENT_LENGTH, MAX_POST_LENGTH } from '../posts/post-options.js';
import { readRemoteNote } from './remote-note.js';

const ORIGIN = 'https://remote.example';
const AUTHOR = `${ORIGIN}/users/bob`;

/**
 * A Note as another server sends it (JSON-LD), with `fields` over the usual
 * ones; an undefined field is left out.
 */
const noteOf = (fields: Record<string, unknown> = {}) =>
  Note.fromJsonLd(
    Object.fromEntries(
      Object.entries({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${ORIGIN}/notes/1`,
        type: 'Note',
        attributedTo: AUTHOR,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: [`${AUTHOR}/followers`],
        content: '<p>Hello</p>',
        published: '2026-12-01T10:00:00Z',
        ...fields,
      }).filter(([, value]) => value !== undefined),
    ),
  );

describe('readRemoteNote', () => {
  it('reads what a post needs, its words as plain text and our own HTML', async () => {
    const note = await readRemoteNote(
      await noteOf({
        content:
          '<p>Hi <b>there</b><script>alert(1)</script> https://example.org/x</p><p>&lt;i&gt;</p>',
      }),
      'post',
    );
    expect(note).toEqual({
      attached: false,
      uri: `${ORIGIN}/notes/1`,
      authorUri: AUTHOR,
      inReplyTo: null,
      context: null,
      addressedTo: [PUBLIC_COLLECTION.href, `${AUTHOR}/followers`],
      audience: null,
      published: new Date('2026-12-01T10:00:00Z'),
      updated: null,
      text: 'Hi there https://example.org/x\n\n<i>',
      html: '<p>Hi there <a href="https://example.org/x" rel="nofollow noopener noreferrer ugc" target="_blank">https://example.org/x</a></p><p>&lt;i&gt;</p>',
      quote: null,
      shareWords: null,
    });
  });

  it('reads when it was edited, by its server’s word', async () => {
    const note = await readRemoteNote(
      await noteOf({ updated: '2026-12-02T08:30:00Z' }),
      'post',
    );
    expect(note?.updated).toEqual(new Date('2026-12-02T08:30:00Z'));
  });

  it('reads the reply a Note is, and a Note without a date', async () => {
    const note = await readRemoteNote(
      await noteOf({ inReplyTo: `${ORIGIN}/notes/0`, published: undefined }),
      'comment',
    );
    expect(note).toMatchObject({
      inReplyTo: `${ORIGIN}/notes/0`,
      published: null,
    });
  });

  it('reads whose wall it is on, by a web address only', async () => {
    const audienceOf = async (audience: string) =>
      (await readRemoteNote(await noteOf({ audience }), 'post'))?.audience;
    expect(await audienceOf(`${ORIGIN}/users/wall`)).toBe(
      `${ORIGIN}/users/wall`,
    );
    expect(await audienceOf('urn:example:wall')).toBeNull();
  });

  it('reads a content map when there is no content', async () => {
    const note = await readRemoteNote(
      await noteOf({
        content: undefined,
        contentMap: { uk: '<p>Привіт</p>' },
      }),
      'post',
    );
    expect(note?.text).toBe('Привіт');
  });

  it('puts a content warning first, for posts and comments alike', async () => {
    for (const kind of ['post', 'comment'] as const) {
      const note = await readRemoteNote(
        await noteOf({
          summary: 'Spoilers &amp; more',
          content: '<p>It ends well</p>',
        }),
        kind,
      );
      expect(note?.text).toBe('Spoilers & more\n\nIt ends well');
    }
  });

  it('links to the original when it has attachments, which are not shown here', async () => {
    const attachment = {
      type: 'Document',
      mediaType: 'image/png',
      url: 'https://files.remote.example/a.png',
    };
    const withWords = await readRemoteNote(
      await noteOf({
        attachment: [attachment],
        url: `${ORIGIN}/@bob/1`,
      }),
      'post',
    );
    expect(withWords?.text).toBe(`Hello\n\n${ORIGIN}/@bob/1`);

    // No words: the link is all there is. No web address: its id.
    const wordless = await readRemoteNote(
      await noteOf({
        content: undefined,
        attachment: attachment,
        url: 'ftp://remote.example/1',
      }),
      'post',
    );
    expect(wordless?.text).toBe(`${ORIGIN}/notes/1`);
    expect(wordless?.html).toContain(`<a href="${ORIGIN}/notes/1"`);

    // An attachment named by its id counts too, and isn't fetched.
    const byId = await readRemoteNote(
      await noteOf({ attachment: `${ORIGIN}/media/1` }),
      'post',
    );
    expect(byId?.text).toBe(`Hello\n\n${ORIGIN}/notes/1`);
  });

  it('is its link when it has no words at all', async () => {
    const note = await readRemoteNote(
      await noteOf({ content: '<p> </p>', url: `${ORIGIN}/@bob/1` }),
      'post',
    );
    expect(note?.text).toBe(`${ORIGIN}/@bob/1`);
  });

  it('cuts a post to its length and a comment to a comment’s, the link kept whole', async () => {
    const long = `<p>${'word '.repeat(2000)}</p>`;
    const post = await readRemoteNote(
      await noteOf({ summary: 'CW', content: long }),
      'post',
    );
    // A space before the ellipsis is dropped: one less, at most.
    expect(post!.text.length).toBeLessThanOrEqual(MAX_POST_LENGTH);
    expect(post!.text.length).toBeGreaterThanOrEqual(MAX_POST_LENGTH - 1);
    expect(post?.text.startsWith('CW\n\nword word')).toBe(true);
    expect(post?.text.endsWith('…')).toBe(true);

    const comment = await readRemoteNote(
      await noteOf({
        content: long,
        attachment: {
          type: 'Image',
          url: 'https://files.remote.example/b.png',
        },
        url: `${ORIGIN}/@bob/1`,
      }),
      'comment',
    );
    expect(comment!.text.length).toBeLessThanOrEqual(MAX_COMMENT_LENGTH);
    expect(comment?.text.endsWith(`…\n\n${ORIGIN}/@bob/1`)).toBe(true);
  });

  describe('quotes', () => {
    const QUOTED =
      'https://here.example/posts/0193a1b2-0000-7000-8000-000000000001';
    const OTHER =
      'https://here.example/posts/0193a1b2-0000-7000-8000-000000000002';
    const CONTEXT = [
      'https://www.w3.org/ns/activitystreams',
      {
        quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
        quoteUrl: 'as:quoteUrl',
        _misskey_quote: 'https://misskey-hub.net/ns#_misskey_quote',
        quoteUri: 'http://fedibird.com/ns#quoteUri',
      },
    ];
    /** The line servers add for those that show no quotes, as Pletyvo and Mastodon write it. */
    const reLine = (url: string) =>
      `<p class="quote-inline">RE: <a href="${url}">${url}</a></p>`;

    it('reads the post it quotes, however its server names it', async () => {
      for (const named of [
        { quote: QUOTED },
        { quoteUrl: QUOTED },
        { _misskey_quote: QUOTED },
        { quoteUri: QUOTED },
        // FEP-e232: a link to an ActivityStreams object among its tags.
        {
          tag: [
            { type: 'Mention', href: 'https://here.example/users/alice' },
            {
              type: 'Link',
              mediaType:
                'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
              href: QUOTED,
              name: `RE: ${QUOTED}`,
            },
          ],
        },
      ]) {
        const note = await readRemoteNote(
          await noteOf({ '@context': CONTEXT, ...named }),
          'post',
        );
        expect(note?.quote).toBe(QUOTED);
      }
    });

    it('quotes nothing for a mention, a web page link, or no web address', async () => {
      for (const fields of [
        { tag: [{ type: 'Mention', href: QUOTED }] },
        { tag: [{ type: 'Link', mediaType: 'text/html', href: QUOTED }] },
        { quoteUrl: 'ftp://here.example/posts/1' },
      ]) {
        const note = await readRemoteNote(
          await noteOf({ '@context': CONTEXT, ...fields }),
          'post',
        );
        expect(note?.quote).toBeNull();
        expect(note?.shareWords).toBeNull();
      }
    });

    it('goes on to the link among the tags when quoteUrl is not a web address', async () => {
      const note = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quoteUrl: 'ftp://here.example/posts/1',
          tag: [
            {
              type: 'Link',
              mediaType: 'application/activity+json',
              href: QUOTED,
            },
          ],
        }),
        'post',
      );
      expect(note?.quote).toBe(QUOTED);
    });

    it('prefers a valid explicit quote to the link among the tags', async () => {
      const note = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quoteUrl: QUOTED,
          tag: [
            {
              type: 'Link',
              mediaType: 'application/activity+json',
              href: OTHER,
            },
          ],
        }),
        'post',
      );
      expect(note?.quote).toBe(QUOTED);
    });

    it('drops the RE: line of what it quotes from its words as a share', async () => {
      const worded = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quoteUrl: QUOTED,
          content: `<p>My words</p>${reLine(QUOTED)}`,
        }),
        'post',
      );
      // As a post, the line stays: it is all that names the quote.
      expect(worded?.text).toBe(`My words\n\nRE: ${QUOTED}`);
      expect(worded?.shareWords).toEqual({
        text: 'My words',
        html: '<p>My words</p>',
      });

      // First, or within the paragraph after a line break (Misskey).
      const first = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quote: QUOTED,
          content: `${reLine(QUOTED)}<p>Mine</p>`,
        }),
        'post',
      );
      expect(first?.shareWords?.text).toBe('Mine');
      const inline = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          _misskey_quote: QUOTED,
          content: `<p>Mine<br><br>RE: <a href="${QUOTED}">${QUOTED}</a></p>`,
        }),
        'post',
      );
      expect(inline?.shareWords?.text).toBe('Mine');

      // The line alone: a share without words.
      const wordless = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quoteUrl: QUOTED,
          content: reLine(QUOTED),
        }),
        'post',
      );
      expect(wordless?.text).toBe(`RE: ${QUOTED}`);
      expect(wordless?.shareWords).toEqual({ text: '', html: '' });
    });

    it('keeps a line about another post, and a long post’s words whole to its length', async () => {
      const other = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quoteUrl: QUOTED,
          content: `<p>Mine</p>${reLine(OTHER)}`,
        }),
        'post',
      );
      expect(other?.shareWords?.text).toBe(`Mine\n\nRE: ${OTHER}`);

      // The line past the length is dropped before the words are cut, so
      // it leaves no cut-off address behind.
      const long = await readRemoteNote(
        await noteOf({
          '@context': CONTEXT,
          quoteUrl: QUOTED,
          content: `<p>${'word '.repeat(2000)}</p>${reLine(QUOTED)}`,
        }),
        'post',
      );
      expect(long!.shareWords!.text.length).toBeLessThanOrEqual(
        MAX_POST_LENGTH,
      );
      expect(long!.shareWords!.text).toMatch(/^word word .*word…$/s);
    });
  });

  it('names the pictures attached, and its words without the link once they are all copied', async () => {
    const picture = (n: number, mediaType = 'image/webp') => ({
      type: 'Document',
      mediaType,
      url: `${ORIGIN}/media/${n}.webp`,
      name: `Picture ${n}`,
    });
    const note = await readRemoteNote(
      await noteOf({ attachment: [picture(1), picture(2)] }),
      'post',
    );
    expect(note?.text).toBe(`Hello\n\n${ORIGIN}/notes/1`);
    expect(note?.pictured).toEqual({
      pictures: [1, 2].map((n) => ({
        url: `${ORIGIN}/media/${n}.webp`,
        alt: `Picture ${n}`,
      })),
      words: { text: 'Hello', html: '<p>Hello</p>' },
    });

    // Pictures alone say nothing.
    const wordless = await readRemoteNote(
      await noteOf({ content: undefined, attachment: [picture(1)] }),
      'post',
    );
    expect(wordless?.pictured?.words).toEqual({ text: '', html: '' });

    const clip = await readRemoteNote(
      await noteOf({ attachment: [picture(1, 'video/mp4')] }),
      'post',
    );
    expect(clip?.pictured?.pictures).toEqual([
      {
        url: `${ORIGIN}/media/1.webp`,
        alt: 'Picture 1',
        video: `${ORIGIN}/media/1.webp`,
      },
    ]);
    expect(clip?.pictured?.words?.text).toBe('Hello');

    // Sound too, or more than a post here has: the link stays.
    for (const attachment of [
      [picture(1), picture(2, 'audio/mpeg')],
      Array.from({ length: 11 }, (_, n) => picture(n)),
    ]) {
      const mixed = await readRemoteNote(await noteOf({ attachment }), 'post');
      expect(mixed?.pictured?.words).toBeNull();
      expect(mixed?.pictured?.pictures.length).toBeLessThanOrEqual(10);
    }
  });

  it('refuses a Note it cannot place: no id, no author, or not on the web', async () => {
    expect(await readRemoteNote(await noteOf({ id: undefined }), 'post')).toBe(
      null,
    );
    expect(
      await readRemoteNote(await noteOf({ attributedTo: undefined }), 'post'),
    ).toBe(null);
    expect(
      await readRemoteNote(
        await noteOf({ id: 'urn:uuid:0b6a3f2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b' }),
        'post',
      ),
    ).toBe(null);
    expect(
      await readRemoteNote(
        await noteOf({ id: `${ORIGIN}/notes/${'x'.repeat(1000)}` }),
        'post',
      ),
    ).toBe(null);
  });
});
