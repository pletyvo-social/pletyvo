import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  type DataSource,
  type EntityManager,
  IsNull,
  LessThan,
  Raw,
  Repository,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { newIdAt } from '../common/ids.js';
import type { RemoteGroupPost } from '../groups/group-members-api.views.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { removeCopiedPictures } from '../media/media.cleanup.js';
import { POST_MEDIA_KINDS } from '../media/media-options.js';
import { MediaService } from '../media/media.service.js';
import { MAX_POST_LENGTH, MAX_POST_MEDIA } from '../posts/post-options.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import { renderPlainText } from '../posts/render-post.js';
import { BetweenServers } from './between-servers.js';
import { lockBefriendedHere } from './posts-for-friends.js';
import { GroupPeers } from './group-peers.js';
import { Budget, inTurns, LATER } from './relay-budget.js';
import { RelayedWrites } from './relayed-writes.js';
import { type NotePicture, withoutQuoteLine } from './remote-note.js';
import { RemotePostPicturesJobs } from './remote-post-pictures.jobs.js';
import { RemotePictures } from './remote-pictures.js';
import type { RemotePostPicturesData } from './remote-post-pictures.jobs.js';
import { QuoteLater, RemotePosts } from './remote-posts.js';
import { cutPlainText, htmlToPlainText } from './remote-text.js';

/** Pictures of one post fetched at once. */
const PICTURES_AT_ONCE = 4;
/** How long the pictures of one post may take in the background. */
const BACKGROUND_BUDGET_MS = 30_000;
/** The same with videos among them. */
const VIDEOS_BUDGET_MS = 10 * 60_000;

/**
 * A line naming the post a Note quotes, as servers write it for those
 * that show no quotes (FederatedPosts.contentOf()), in plain text.
 */
const QUOTE_LINE = /^RE: https?:\/\/\S+$/;

/** The lines of plain text naming what it quotes. */
const quoteLines = (text: string): Set<string> =>
  new Set(text.split('\n').filter((line) => QUOTE_LINE.test(line)));

/** The words of a post of a wall elsewhere, as RemotePosts keeps a Note's. */
const wordsOf = (contentHtml: string) => {
  const text = htmlToPlainText(contentHtml, MAX_POST_LENGTH);
  return { text, html: renderPlainText(text) };
};

/** The words of a share of a post here, without the line naming it. */
const shareWordsOf = (contentHtml: string, quote: string) => {
  const text = cutPlainText(
    withoutQuoteLine(contentHtml, quote, MAX_POST_LENGTH),
    MAX_POST_LENGTH,
  );
  return { text, html: text ? renderPlainText(text) : '' };
};

/**
 * A post of a wall on another Pletyvo server, as its server answers it,
 * with the visibility it gets here (a group's `members` is `followers`).
 */
export type KeptWallPost = Omit<RemoteGroupPost, 'visibility'> & {
  visibility: 'public' | 'followers' | 'wall_only';
};

/**
 * What the copy of a post someone here just wrote on another server shows:
 * their own uploads, or a sticker here, instead of pictures fetched back.
 */
export interface OwnAttachments {
  ownerActorId: string;
  mediaIds: string[];
  stickerId?: string;
  /** The copy here of a sticker of the group's. */
  stickerMediaId?: string | null;
}

/** A time another server gives, never later than now. */
export const notLater = (time: Date | null): Date | null =>
  time && new Date(Math.min(time.getTime(), Date.now()));

/** Whether `uri` is an address of `actor`'s own server. */
export function ofServer(actor: Actor, uri: string): boolean {
  try {
    return new URL(uri).origin === new URL(actor.uri).origin;
  } catch {
    return false;
  }
}

/**
 * The posts of walls on other Pletyvo servers that their servers show
 * people here, kept here by uri (as RemotePosts keeps those its server
 * sends), with their pictures copied here.
 */
@Injectable()
export class RemoteWallPosts {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    private readonly servers: BetweenServers,
    private readonly pictures: RemotePictures,
    private readonly remotePosts: RemotePosts,
    private readonly peers: GroupPeers,
    private readonly blocks: FederationBlocks,
    private readonly media: MediaService,
    private readonly relayed: RelayedWrites,
    private readonly jobs: RemotePostPicturesJobs,
  ) {}

  /**
   * Copies here the pictures of a post or comment its server sent
   * (RemotePosts), in the background, and takes the link to the original
   * out of its words once all of them are here (`words`). Only of Pletyvo
   * servers, not blocked; not of a post edited or deleted since: it is
   * dated `revision` and says `text`, or `words` as its wall page shows it.
   * Whether one may still come: to be tried again.
   */
  async copyPictures({
    postId,
    revision,
    text,
    pictures,
    words,
  }: RemotePostPicturesData): Promise<boolean> {
    const post = await this.posts.findOneBy({
      id: postId,
      deletedAt: IsNull(),
    });
    if (
      !post ||
      (post.editedAt?.getTime() ?? null) !== revision ||
      ((post.contentSource ?? '') !== text &&
        post.contentSource !== words?.text)
    )
      return false;
    const author = await this.actorRows.findOneBy({ id: post.authorActorId });
    // Of someone here, in a group there: that group's server is asked.
    if (
      !author ||
      (await this.blocks.isBlockedUrl(author.domain ? author.uri : post.uri))
    )
      return false;
    // Its own server, which is its group's for a member's on a third one.
    const pletyvo = await this.peers.status(new URL(post.uri).host, 'profiles');
    if (pletyvo !== 'yes') return pletyvo === 'unknown';
    return this.keepPictures(
      post,
      author,
      pictures,
      new Budget(
        pictures.some(({ video }) => video)
          ? VIDEOS_BUDGET_MS
          : BACKGROUND_BUDGET_MS,
      ),
      { words, background: true },
    );
  }

  /**
   * Keeps a post of `wall` here, by uri, as RemotePosts keeps those its
   * server sends: its words read as plain text (its HTML is not trusted),
   * dated when it says it was written but never later than now. A share
   * as its Note: of a post that can be had, a share of it, without the line
   * naming it (RemotePosts.quotedPost()); of anything else, its words and that
   * line. One for followers only while someone here may read it
   * (`readHere()`): an active member of the group whose wall it is, or a
   * friend of its author. Null when its author can't be read.
   *
   * On a group's wall its server says who wrote what, people of any
   * server; but of someone here, only what this server sent it for them
   * (RelayedWrites), whose words change by their edits from here alone.
   * With `own`, the post shows that in place of the pictures there.
   */
  async keep(
    wall: Actor,
    item: KeptWallPost,
    budget: Budget,
    asked: Date,
    own?: OwnAttachments,
  ): Promise<Post | null> {
    // Only a post stored on the wall's own server: never one of this
    // server or a third one. On a person's wall, by its own people alone.
    if (
      !ofServer(wall, item.uri) ||
      (wall.type !== 'group' && !ofServer(wall, item.author.uri))
    )
      return null;
    const known = await this.posts.findOneBy({ uri: item.uri });
    if (known) {
      // Kept for this wall alone: a post, never a comment.
      if (known.replyToPostId !== null) return null;
      if (
        known.wallActorId !== wall.id &&
        !(await this.moveToWall(wall, known, item))
      )
        return null;
      if (!known.deletedAt && (await this.writtenHere(known)))
        return this.refreshPictures(known, item, budget);
      if (!known.deletedAt) await this.checkQuote(known, item, budget);
      const words = await this.wordsOfKnown(known, item);
      // An answer that drops what it quotes changes nothing of its words.
      const now = words ? item : { ...item, editedAt: known.editedAt };
      const { text, html } = words ?? {
        text: known.contentSource,
        html: known.contentHtml,
      };
      // Forgotten when nobody here was a member (RemoteGroupMemberships
      // .forget()): back, as its server shows it now.
      if (known.deletedAt) {
        const back = await this.wordsBack(known, { text, html });
        return (
          back &&
          this.revive(wall, known, now, back.text, back.html, budget, asked)
        );
      }
      return this.refreshContent(known, now, budget, text, html);
    }
    const author = await this.servers.actorOrLater(item.author.uri, budget);
    if (author === LATER) {
      budget.incomplete = true;
      return null;
    }
    if (!author || !(await this.sentFromHere(author, wall, item))) return null;
    // A quote of a post is a share of it, as RemotePosts.created()
    // keeps the Note.
    const shared = await this.quotedBy(item, author, budget);
    const { text, html } =
      shared && item.quote
        ? shareWordsOf(item.contentHtml, item.quote)
        : wordsOf(item.contentHtml);
    const { visibility } = item;
    const insert = (manager: EntityManager) =>
      manager
        .createQueryBuilder()
        .insert()
        .into(Post)
        .values({
          // Where it was written among the rest, not when it came.
          id: newIdAt(item.createdAt),
          uri: item.uri,
          authorActorId: author.id,
          wallActorId: wall.id,
          visibility,
          replyToPostId: null,
          sharedPostId: shared ? shared.id : null,
          contentSource: text,
          contentHtml: html,
          createdAt: () => 'LEAST(CAST(:published AS timestamptz), now())',
          editedAt: notLater(item.editedAt),
        })
        .setParameter('published', item.createdAt)
        .orIgnore()
        .returning('id')
        .execute();
    // Whether this request stored it (one at the same time found it stored).
    let stored: boolean;
    if (visibility === 'followers') {
      const kept = await this.db.transaction(async (manager) => {
        if (!(await this.readHere(manager, wall, author.id))) return null;
        return (await insert(manager)).raw.length > 0;
      });
      if (kept === null) return null;
      stored = kept;
    } else {
      stored = (await insert(this.db.manager)).raw.length > 0;
    }
    const post = await this.posts.findOneBy({ uri: item.uri });
    if (post && stored && !(own && (await this.attachOwn(post, own))))
      await this.keepPictures(post, author, item.media, budget);
    return post;
  }

  /**
   * The words a forgotten post or comment comes back with: `there`, as its
   * server shows it, or, for one someone here wrote, theirs as they were
   * here. Null for one of theirs that was deleted, not forgotten: that
   * server can't bring it back.
   */
  async wordsBack(
    known: Post,
    there: { text: string | null; html: string },
  ): Promise<{ text: string | null; html: string } | null> {
    if (!(await this.writtenHere(known))) return there;
    if (known.forgottenSource == null) return null;
    const text = known.forgottenSource || null;
    return { text, html: text ? renderPlainText(text) : '' };
  }

  /** Whether someone here wrote the post, on another server. */
  async writtenHere(post: Pick<Post, 'authorActorId'>): Promise<boolean> {
    return this.actorRows.existsBy({
      id: post.authorActorId,
      domain: IsNull(),
    });
  }

  /**
   * Whether `author` may be kept as who wrote `item` in `group`, as its
   * server says: of someone here, only what this server sent for them, by
   * the draft it names.
   */
  async sentFromHere(
    author: Actor,
    group: Actor,
    { uri, draft }: { uri: string; draft?: string },
  ): Promise<boolean> {
    if (author.domain !== null) return true;
    return (
      !!draft &&
      (await this.relayed.confirm(
        { actorId: author.id, groupActorId: group.id, draftId: draft },
        uri,
      ))
    );
  }

  /** The pictures a post of someone here lacks still; never other words than theirs. */
  refreshPictures(
    known: Post,
    { media }: Pick<KeptWallPost, 'media'>,
    budget: Budget,
  ): Promise<Post> {
    if (known.stickerId || known.stickerMediaId) return Promise.resolve(known);
    return this.refreshContent(
      known,
      { editedAt: known.editedAt, media },
      budget,
    );
  }

  /** Shows `own` with the post; false when it can no longer be (the uploads are gone). */
  async attachOwn(
    post: Post,
    { ownerActorId, mediaIds, stickerId, stickerMediaId }: OwnAttachments,
  ): Promise<boolean> {
    if (stickerId || stickerMediaId) {
      const sticker = { stickerId, stickerMediaId };
      await this.posts.update({ id: post.id }, sticker);
      Object.assign(post, sticker);
      return true;
    }
    if (mediaIds.length === 0) return false;
    try {
      await this.db.transaction(async (manager) => {
        await this.media.claim(
          manager,
          ownerActorId,
          mediaIds,
          POST_MEDIA_KINDS,
        );
        await manager.insert(
          PostMedia,
          mediaIds.map((mediaId, position) => ({
            postId: post.id,
            mediaId,
            position,
          })),
        );
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * What `item` shares (RemotePosts.quotedPost()), or null: also while it
   * can't be had yet, and then the next view of the wall asks again
   * (`checkQuote()`).
   */
  private async quotedBy(
    item: KeptWallPost,
    author: Actor,
    budget: Budget,
  ): Promise<Post | null> {
    if (!item.quote) return null;
    try {
      return await this.remotePosts.quotedPost(item.quote, author, budget);
    } catch (error) {
      if (!(error instanceof QuoteLater)) throw error;
      budget.incomplete = true;
      return null;
    }
  }

  /**
   * Sets right what a post kept here shares, by what its server answers
   * now: one kept with a line naming a post of another server, which
   * couldn't be had then, becomes a share of it once it can; and what a
   * share shares is checked once the answer leaves it out
   * (RemotePosts.checkShared()). `known` is changed as its row is.
   */
  private async checkQuote(
    known: Post,
    item: KeptWallPost,
    budget: Budget,
  ): Promise<void> {
    if (known.sharedPostId) {
      if (!item.quote) await this.remotePosts.checkShared(known, budget);
      return;
    }
    if (
      !item.quote ||
      (known.editedAt && (!item.editedAt || item.editedAt < known.editedAt))
    )
      return;
    const author = await this.actorRows.findOneBy({ id: known.authorActorId });
    const shared = author && (await this.quotedBy(item, author, budget));
    // A quote of a post here that was no share when it came stays none.
    if (
      !shared ||
      (await this.actorRows.existsBy({
        id: shared.authorActorId,
        domain: IsNull(),
      }))
    )
      return;
    const { text, html } = shareWordsOf(item.contentHtml, item.quote);
    const { affected } = await this.posts.update(
      {
        id: known.id,
        sharedPostId: IsNull(),
        deletedAt: IsNull(),
        contentSource: known.contentSource ?? IsNull(),
        // Not over an edit that came meanwhile, though it left the words.
        // To the millisecond, as `known` has it.
        editedAt: known.editedAt
          ? Raw((at) => `date_trunc('milliseconds', ${at}) = :revision`, {
              revision: known.editedAt,
            })
          : IsNull(),
      },
      { sharedPostId: shared.id, contentSource: text, contentHtml: html },
    );
    if (affected)
      Object.assign(known, {
        sharedPostId: shared.id,
        contentSource: text,
        contentHtml: html,
      });
  }

  /**
   * The words a post kept here takes from what its server answers now, as
   * its Note would bring them (RemotePosts.updated()); null when the
   * answer drops what it quotes, which never takes the words it has. A
   * share of a post here keeps its words without the line naming it while
   * the answer quotes what it shares (or a share of that); any other post
   * keeps every line naming what it quotes (`RE: {link}`, `QUOTE_LINE`).
   * What it shares gone there since, or an answer that leaves the quote
   * out, would blank or cut it.
   */
  private async wordsOfKnown(
    known: Post,
    item: KeptWallPost,
  ): Promise<{ text: string; html: string } | null> {
    if (known.sharedPostId) {
      const quoted = item.quote
        ? await this.posts.findOneBy({ uri: item.quote })
        : null;
      return quoted &&
        item.quote &&
        (quoted.id === known.sharedPostId ||
          quoted.sharedPostId === known.sharedPostId)
        ? shareWordsOf(item.contentHtml, item.quote)
        : null;
    }
    const words = wordsOf(item.contentHtml);
    const lines = quoteLines(words.text);
    return [...quoteLines(known.contentSource ?? '')].every((line) =>
      lines.has(line),
    )
      ? words
      : null;
  }

  /**
   * A newer revision can remove a picture without changing the text.
   * Keep later Updates and retry missing pictures only for the current revision.
   */
  async refreshContent(
    known: Post,
    item: Pick<KeptWallPost, 'editedAt' | 'media'>,
    budget: Budget,
    text = known.contentSource,
    html = known.contentHtml,
  ) {
    const { editedAt, media } = item;
    if (known.editedAt && (!editedAt || editedAt < known.editedAt))
      return known;
    if (
      known.contentSource !== text ||
      (editedAt && (!known.editedAt || editedAt > known.editedAt))
    ) {
      await this.db.transaction(async (manager) => {
        const query = manager
          .getRepository(Post)
          .createQueryBuilder()
          .update(Post)
          .set({
            contentSource: text,
            contentHtml: html,
            editedAt: notLater(editedAt),
          })
          .where({ id: known.id, deletedAt: IsNull() });
        if (editedAt)
          query.andWhere(
            '(edited_at IS NULL OR edited_at < LEAST(CAST(:edited AS timestamptz), now()))',
            { edited: editedAt },
          );
        else query.andWhere('edited_at IS NULL');
        const result = await query.execute();
        if (result.affected && !media.length)
          await removeCopiedPictures(manager, known.id);
      });
      known = await this.posts.findOneByOrFail({ id: known.id });
    }
    if (
      media.length &&
      !known.deletedAt &&
      !(known.editedAt && (!editedAt || editedAt < known.editedAt)) &&
      !(await this.db.manager.existsBy(PostMedia, { postId: known.id }))
    ) {
      const author = await this.actorRows.findOneBy({
        id: known.authorActorId,
      });
      if (author) await this.keepPictures(known, author, media, budget);
    }
    return known;
  }

  /**
   * A post forgotten here (deleted when nobody here was a member of its
   * group, or a friend of its author: one for followers) brought back as
   * its server shows it: words, pictures, its place. Only while someone
   * here may read it again (`readHere()`), and only when it was forgotten
   * before its page was `asked` for: deleted since, its server's deletion
   * came meanwhile. Null when it can't be.
   */
  private async revive(
    wall: Actor,
    known: Post,
    item: KeptWallPost,
    text: string | null,
    html: string,
    budget: Budget,
    asked: Date,
  ): Promise<Post | null> {
    if (known.visibility !== 'followers') return null;
    const revived = await this.db.transaction(async (manager) => {
      if (
        known.visibility === 'followers' &&
        !(await this.readHere(manager, wall, known.authorActorId))
      )
        return false;
      const { affected } = await manager.update(
        Post,
        { id: known.id, deletedAt: LessThan(asked) },
        {
          deletedAt: null,
          forgottenSource: null,
          contentSource: text,
          contentHtml: html,
          editedAt: notLater(item.editedAt),
        },
      );
      return !!affected;
    });
    if (!revived) return null;
    const post = await this.posts.findOneByOrFail({ id: known.id });
    const author = await this.actorRows.findOneBy({ id: post.authorActorId });
    if (author) await this.keepPictures(post, author, item.media, budget);
    return post;
  }

  /**
   * Whether someone here may read a post for followers on `wall` by
   * `authorId`, held so until `manager`'s transaction ends: on a group's
   * wall, an active member of the group (its row read `FOR SHARE`, so the
   * last member leaving meanwhile either comes first or waits and takes
   * the post with the rest: RemoteGroupMemberships.forget()); on a
   * person's, a friend of its author (`lockBefriendedHere()`, as
   * RemotePosts keeps the posts for friends their server sends, and
   * `forgetPostsForFriends()` forgets them).
   */
  private async readHere(
    manager: EntityManager,
    wall: Actor,
    authorId: string,
  ): Promise<boolean> {
    if (wall.type !== 'group') return lockBefriendedHere(manager, authorId);
    await manager.query('SELECT id FROM actors WHERE id = $1 FOR SHARE', [
      wall.id,
    ]);
    return manager.existsBy(GroupMember, {
      groupActorId: wall.id,
      status: 'active',
    });
  }

  /**
   * A public post of the wall kept here on its author's own wall, before
   * anyone here was a member (RemotePosts, for someone who follows them),
   * moved onto the wall's: its server lists it there. Whether it is on
   * the wall now.
   */
  private async moveToWall(
    wall: Actor,
    known: Post,
    item: KeptWallPost,
  ): Promise<boolean> {
    if (
      known.wallActorId !== known.authorActorId ||
      known.visibility !== 'public' ||
      item.visibility !== 'public'
    )
      return false;
    const author = await this.actorRows.findOneBy({ uri: item.author.uri });
    if (author?.id !== known.authorActorId) return false;
    const { affected } = await this.posts.update(
      { id: known.id, wallActorId: known.authorActorId },
      { wallActorId: wall.id },
    );
    if (!affected) return false;
    known.wallActorId = wall.id;
    return true;
  }

  /**
   * Copies a kept post's pictures here, in order, as its own (post_media),
   * unless it has some already: all of them at once, or none while one may
   * still come (LATER: the next request copies them again), leaving out
   * those that can't be had. Once, however many requests copy them at the
   * same time: the first to write them all wins. What isn't written is left
   * unattached, for the media cleanup. With `words`, the post says those
   * from then on, when none was left out. Whether one may still come.
   * Videos take longer than a request may: outside the `background`, a post
   * with one is queued for it (`copyPictures()`).
   */
  private async keepPictures(
    post: Post,
    author: Actor,
    pictures: NotePicture[],
    budget: Budget,
    {
      words = null,
      background = false,
    }: {
      words?: { text: string; html: string } | null;
      background?: boolean;
    } = {},
  ): Promise<boolean> {
    if (!background && pictures.some(({ video }) => video)) {
      await this.jobs.add({
        postId: post.id,
        revision: post.editedAt?.getTime() ?? null,
        text: post.contentSource ?? '',
        pictures: pictures.map(({ url, alt, video }) => ({ url, alt, video })),
        words,
      });
      return false;
    }
    const copied = await inTurns(
      pictures.slice(0, MAX_POST_MEDIA),
      PICTURES_AT_ONCE,
      ({ url, alt, video }) =>
        video
          ? this.pictures.copyVideo(author, { video, alt }, budget)
          : this.pictures.copy(author, { url, alt }, 'post_image', budget),
    );
    if (copied.includes(LATER)) {
      budget.incomplete = true;
      return true;
    }
    const ids = copied.filter((id) => typeof id === 'string');
    if (ids.length === 0) return false;
    await this.db.transaction(async (manager) => {
      // Held until written, so of two requests the second finds them.
      const current = await manager.findOne(Post, {
        where: { id: post.id, deletedAt: IsNull() },
        lock: { mode: 'for_no_key_update' },
      });
      // Two edits may have one date: its words tell them apart.
      if (
        !current ||
        current.editedAt?.getTime() !== post.editedAt?.getTime() ||
        (current.contentSource !== post.contentSource &&
          current.contentSource !== words?.text)
      )
        return;
      if (words && ids.length === copied.length)
        await manager.update(
          Post,
          { id: post.id },
          { contentSource: words.text, contentHtml: words.html },
        );
      // Those it has stay, unless some were missing and fewer are now.
      const had = await manager.countBy(PostMedia, { postId: post.id });
      if (had >= ids.length) return;
      if (had > 0) await removeCopiedPictures(manager, post.id);
      await manager.insert(
        PostMedia,
        ids.map((mediaId, position) => ({
          postId: post.id,
          mediaId,
          position,
        })),
      );
    });
    return false;
  }
}
