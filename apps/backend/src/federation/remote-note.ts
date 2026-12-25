import { Document, Image, Link, type Note } from '@fedify/vocab';
import { z } from 'zod';
import { normalizePlainText } from '../common/plain-text.js';
import { STORED_VIDEO_TYPE } from '../media/media-options.js';
import {
  MAX_COMMENT_LENGTH,
  MAX_POST_LENGTH,
  MAX_POST_MEDIA,
} from '../posts/post-options.js';
import { renderPlainText } from '../posts/render-post.js';
import { cutPlainText, htmlToPlainText } from './remote-text.js';

/** What a Note from another server becomes here. */
export type RemoteNoteKind = 'post' | 'comment';

const MAX_LENGTH: Record<RemoteNoteKind, number> = {
  post: MAX_POST_LENGTH,
  comment: MAX_COMMENT_LENGTH,
};

/**
 * The longest id or link of a Note taken. Real ones are far shorter; this
 * keeps the link to the original whole within a comment's length.
 */
const MAX_URI_LENGTH = 1000;
const webUrl = z.url({ protocol: /^https?$/ }).max(MAX_URI_LENGTH);

/** A picture, or a video, among a Note's attachments. */
const notePictureSchema = z.object({
  url: webUrl,
  alt: z
    .string()
    .transform((text) => text.slice(0, 1500))
    .nullable(),
  /** The MP4, when it is a video. */
  video: webUrl.optional(),
});
export type NotePicture = z.infer<typeof notePictureSchema>;

/**
 * The media types of a link to an ActivityStreams object among a Note's
 * tags (FEP-e232), which is how some servers name the post a Note quotes.
 */
const OBJECT_LINK_TYPES: readonly string[] = [
  'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
  'application/activity+json',
];

/** The fields of a Note read here, as Fedify parsed them. */
const remoteNoteSchema = z.object({
  uri: webUrl,
  authorUri: webUrl,
  inReplyTo: webUrl.nullable(),
  /** What the whole thread is under, if it names it by a web address. */
  context: webUrl.nullable().catch(null),
  addressedTo: z.array(z.string()),
  content: z.string().nullable(),
  summary: z.string().nullable(),
  /** Its page on its own server, if it names one on the web. */
  url: webUrl.nullable().catch(null),
  attached: z.boolean(),
  published: z.date().nullable(),
  updated: z.date().nullable(),
  /** The post it quotes, if it names one by a web address. */
  quote: webUrl.nullable().catch(null),
  /** Whose wall it is on, if it names one by a web address. */
  audience: webUrl.nullable().catch(null),
});

/** A Note from another server, as a post or a comment stores it. */
export interface RemoteNote {
  attached: boolean;
  /**
   * The pictures attached, as many as a post here may have, left out when
   * there are none. `words` is what the post says once they are copied
   * here, without the link to the original; null when something else is
   * attached too, which only that link leads to.
   */
  pictured?: {
    pictures: NotePicture[];
    words: { text: string; html: string } | null;
  };
  /** Its ActivityPub id: the stored post's `uri`. */
  uri: string;
  /** Whom it is attributed to (the first one, if it names several). */
  authorUri: string;
  /** The id of what it replies to, if it is a reply. */
  inReplyTo: string | null;
  /** Its `context`: for a reply to a comment, the post both are under, as Pletyvo servers say it. */
  context: string | null;
  /** The ids in its `to` and `cc`. */
  addressedTo: string[];
  /** Its `audience`: whose wall it is on, as Pletyvo servers say it; null on its author's own. */
  audience: string | null;
  /** When it was written, by its server's word; null if it doesn't say. */
  published: Date | null;
  /** When it was last edited, by its server's word; null if it doesn't say. */
  updated: Date | null;
  /** Its words as plain text (`contentSource`), within the kind's length. */
  text: string;
  /** `text` rendered as our own posts are (`contentHtml`). */
  html: string;
  /**
   * The id of the post it quotes, if it names one: FEP-044f's `quote`,
   * `quoteUrl` or one of its aliases (Misskey's `_misskey_quote`,
   * Fedibird's `quoteUri`), or a link to an ActivityStreams object among
   * its tags (FEP-e232).
   */
  quote: string | null;
  /**
   * Its words as a share of `quote` keeps them, null when it quotes
   * nothing: `text` and `html` without the line `RE: {quote}` that servers
   * add for those that show no quotes (the share shows the post itself),
   * both empty when that line is all it says.
   */
  shareWords: { text: string; html: string } | null;
}

/**
 * What is kept of a Note from another server, as a post or a comment
 * (`kind`, which sets the length: MAX_POST_LENGTH or MAX_COMMENT_LENGTH); null
 * when it has no usable id or author. Its HTML is never kept: its content
 * warning (`summary`) and its content become plain text, in that order, a
 * paragraph each (`htmlToPlainText()`), cut to the length, then rendered as
 * our own posts are. A Note with attachments ends with a paragraph linking
 * to the original (its `url` when that is a web address, else its id),
 * which stays whole, and a Note with no words is that link alone; that is
 * what shows until its pictures (`pictured`) are copied here, which is done
 * for Pletyvo servers only (RemoteWallPosts.copyPictures()).
 * A Note that quotes a post keeps its words twice: as they are, and as a
 * share of that post keeps them (`shareWords`).
 * Nothing is fetched: what it names only by id is never dereferenced.
 */
export async function readRemoteNote(
  note: Note,
  kind: RemoteNoteKind,
): Promise<RemoteNote | null> {
  const url = note.url;
  const parsed = remoteNoteSchema.safeParse({
    uri: note.id?.href,
    authorUri: note.attributionId?.href,
    inReplyTo: note.replyTargetId?.href ?? null,
    context: note.contextIds[0]?.href ?? null,
    addressedTo: [...note.toIds, ...note.ccIds].map((id) => id.href),
    content: note.content?.toString() ?? null,
    summary: note.summary?.toString() ?? null,
    // A URL, or a Link to one.
    url: (url instanceof URL ? url : url?.href)?.href ?? null,
    attached: await hasAttachments(note),
    published: note.published
      ? new Date(note.published.epochMilliseconds)
      : null,
    updated: note.updated ? new Date(note.updated.epochMilliseconds) : null,
    quote: (await quoteOf(note))?.href ?? null,
    audience: note.audienceId?.href ?? null,
  });
  if (!parsed.success) return null;
  const { content, summary, attached, quote, ...fields } = parsed.data;
  const max = MAX_LENGTH[kind];
  const link = fields.url ?? fields.uri;
  // The content warning, then the content's words (as plain text), cut to
  // the length; with room for the link, and the blank line before it.
  const textOf = (words: string, linked = attached) => {
    const kept = cutPlainText(
      [summary ? htmlToPlainText(summary, max) : '', words]
        .filter(Boolean)
        .join('\n\n'),
      linked ? max - link.length - 2 : max,
    );
    return [kept, linked ? link : ''].filter(Boolean).join('\n\n');
  };
  const words = content ? htmlToPlainText(content, max) : '';
  const text = textOf(words) || link;
  const { pictures, complete } = await picturesOf(note);
  const alone = textOf(words, false);
  return {
    attached,
    ...(pictures.length > 0 && {
      pictured: {
        pictures,
        words: complete
          ? { text: alone, html: alone ? renderPlainText(alone) : '' }
          : null,
      },
    }),
    uri: fields.uri,
    authorUri: fields.authorUri,
    inReplyTo: fields.inReplyTo,
    context: fields.context,
    addressedTo: fields.addressedTo,
    audience: fields.audience,
    published: fields.published,
    updated: fields.updated,
    text,
    html: renderPlainText(text),
    quote,
    shareWords: quote ? shareWordsOf(content, quote, max, textOf) : null,
  };
}

/**
 * The words of a Note quoting `quote` as a share keeps them: its content
 * without the line `RE: {quote}` (`textOf()` then makes them a post's).
 */
function shareWordsOf(
  content: string | null,
  quote: string,
  max: number,
  textOf: (words: string) => string,
): { text: string; html: string } {
  const text = textOf(withoutQuoteLine(content, quote, max));
  return { text, html: text ? renderPlainText(text) : '' };
}

/**
 * The plain text of HTML quoting `quote` (a Note's content, or a post of
 * a wall on another Pletyvo server, which says what its Note says)
 * without the line `RE: {quote}`, not cut yet. It is read past `max` by
 * that line, so the line goes before the words are cut, and leaves no
 * cut-off address behind.
 */
export function withoutQuoteLine(
  content: string | null,
  quote: string,
  max: number,
): string {
  const line = `RE: ${quote}`;
  const words = content
    ? htmlToPlainText(content, max + line.length + 2)
        .split('\n')
        .filter((each) => each !== line)
        .join('\n')
    : '';
  // One blank line between paragraphs, as before the line went.
  return normalizePlainText(words, { multiline: true });
}

/**
 * The post a Note quotes, as its server names it: FEP-044f's `quote`
 * first, then `quoteUrl` (or what Fedify reads as it), then the first link
 * to an ActivityStreams object among its tags (FEP-e232). One that is not a
 * usable web address is passed over for the next. Read as it came: nothing
 * is fetched.
 */
async function quoteOf(note: Note): Promise<URL | null> {
  for (const named of [note.quoteId, note.quoteUrl])
    if (isWebUrl(named)) return named;
  for await (const tag of note.getTags({
    documentLoader: refuse,
    suppressError: true,
  })) {
    if (
      tag instanceof Link &&
      isWebUrl(tag.href) &&
      OBJECT_LINK_TYPES.includes(tag.mediaType ?? '')
    )
      return tag.href;
  }
  return null;
}

/** Whether a candidate for the quote passes what the schema asks of a link, so one that does not is passed over. */
function isWebUrl(url: URL | null): url is URL {
  return url !== null && webUrl.safeParse(url.href).success;
}

/**
 * Whether the Note has attachments, read as it came. Those it names by id
 * (or embeds with one) are counted by their ids; embedded ones without an
 * id, as Mastodon sends its pictures, are read where they are. A document
 * loader that refuses everything makes sure none is fetched.
 */
async function hasAttachments(note: Note): Promise<boolean> {
  if (note.attachmentIds.length > 0) return true;
  const first = await note
    .getAttachments({ documentLoader: refuse, suppressError: true })
    [Symbol.asyncIterator]()
    .next();
  return !first.done;
}

/**
 * The pictures and videos a Note embeds, read as it came (nothing is fetched), as many
 * as a post here may have; `complete` when they are all it has attached.
 */
async function picturesOf(
  note: Note,
): Promise<{ pictures: NotePicture[]; complete: boolean }> {
  const pictures: NotePicture[] = [];
  // Those named by an id may not be embedded: they can't be told apart.
  let complete = note.attachmentIds.length === 0;
  for await (const attachment of note.getAttachments({
    documentLoader: refuse,
    suppressError: true,
  })) {
    let picture: NotePicture | undefined;
    if (attachment instanceof Document) {
      const { url: link, mediaType } = attachment;
      const url = (link instanceof URL ? link : link?.href)?.href;
      const video = mediaType === STORED_VIDEO_TYPE;
      if (
        video ||
        attachment instanceof Image ||
        mediaType?.startsWith('image/')
      )
        picture = notePictureSchema.safeParse({
          url,
          alt: attachment.name?.toString() ?? null,
          ...(video && { video: url }),
        }).data;
    }
    if (!picture || pictures.length >= MAX_POST_MEDIA) complete = false;
    else pictures.push(picture);
  }
  return { pictures, complete };
}

function refuse(): Promise<never> {
  return Promise.reject(new Error('Attachments are not fetched'));
}
