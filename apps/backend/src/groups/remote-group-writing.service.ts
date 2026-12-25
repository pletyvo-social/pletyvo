import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import { GroupPeers } from '../federation/group-peers.js';
import { Budget, databaseNow } from '../federation/relay-budget.js';
import { RelayedWrites } from '../federation/relayed-writes.js';
import {
  notLater,
  ofServer,
  type OwnAttachments,
  RemoteWallPosts,
} from '../federation/remote-wall-posts.js';
import { POST_MEDIA_KINDS } from '../media/media-options.js';
import { MediaService } from '../media/media.service.js';
import { deletePost } from '../posts/delete-post.js';
import { Post } from '../posts/post.entity.js';
import type {
  CreateCommentInput,
  CreatePostInput,
} from '../posts/post.schemas.js';
import type { ReactionsView } from '../posts/post.views.js';
import { renderPlainText } from '../posts/render-post.js';
import { Sticker } from '../stickers/sticker.entity.js';
import { StickersService } from '../stickers/stickers.service.js';
import { RemoteGroupStickers } from './remote-group-stickers.service.js';
import { GroupMember } from './group-member.entity.js';
import type { SentMedium, SentPicture } from './group-members-api.schemas.js';
import {
  remoteCommentSchema,
  remoteGroupPostSchema,
  remoteReactionsAnswerSchema,
} from './group-members-api.views.js';
import {
  type CommentThere,
  reactionsFrom,
  RemoteGroupsService,
} from './remote-groups.service.js';

/** From this `groupMembers` in NodeInfo on, a server takes everything here. */
export const WRITING_LEVEL = 2;

/** From this one on, videos in posts too. */
export const VIDEOS_LEVEL = 3;

/**
 * How long a request that has the group's server fetch pictures from here
 * may take: longer than that server gives itself for them.
 */
export const PICTURES_TIMEOUT_MS = 25_000;

/** The same with videos among them; only the worker waits so long. */
const VIDEOS_TIMEOUT_MS = 5 * 60_000;

const postNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'POST_NOT_FOUND',
    'errors.posts.notFound',
  );

/** What of a post or comment is sent along with its words. */
interface Outgoing {
  as?: string;
  media: SentMedium[];
  sticker?: { id: string } | SentPicture;
  /** What the copy kept here shows of it, so nothing is fetched back. */
  own: OwnAttachments;
}

/**
 * What people here write in groups on other Pletyvo servers, and change
 * there (docs/guide/federation.md): sent to the group's server in their
 * name (RemoteGroupsService.call()), which checks what they may do and
 * stores it; then kept here as that server answers it. Nothing here
 * decides what they may do there. A server that takes comments of words
 * alone (`groupMembers` 1) gets those, as before.
 */
@Injectable()
export class RemoteGroupWriting {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly groups: RemoteGroupsService,
    private readonly peers: GroupPeers,
    private readonly wallPosts: RemoteWallPosts,
    private readonly relayed: RelayedWrites,
    private readonly media: MediaService,
    private readonly stickers: StickersService,
    private readonly groupStickers: RemoteGroupStickers,
  ) {}

  /** Whether the group's server takes more than words in comments; a silent one is a 502. */
  async takesAll(group: Actor): Promise<boolean> {
    const { host } = new URL(group.uri);
    if ((await this.peers.status(host)) === 'unknown')
      throw this.groups.unreachable(group);
    return (await this.peers.level(host)) >= WRITING_LEVEL;
  }

  /** As `takesAll()`, for the post or comment on its wall. */
  async takesAllOn(post: Pick<Post, 'wallActorId'>): Promise<boolean> {
    return this.takesAll(await this.groups.wallOf(post));
  }

  /**
   * Checks that the group `name` names is there, and that its server takes
   * posts of people here and, with `videos`, those.
   */
  async takesPosts(
    viewer: Viewer,
    name: string,
    { videos }: { videos: boolean },
  ): Promise<void> {
    const group = await this.groups.group(viewer, name);
    await this.ready(group);
    if (
      videos &&
      (await this.peers.level(new URL(group.uri).host)) < VIDEOS_LEVEL
    )
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'VIDEOS_NOT_TAKEN',
        'errors.media.videosNotTaken',
      );
  }

  /** Posts on the wall of the group `name` names; the post, kept here. With `videos`, those are taken too. */
  async post(
    viewer: Viewer,
    name: string,
    input: CreatePostInput,
    { videos = false }: { videos?: boolean } = {},
  ): Promise<Post> {
    const group = await this.groups.group(viewer, name);
    await this.ready(group);
    const { own, ...sent } = await this.outgoing(viewer, group, input, {
      videos,
    });
    const draft = await this.draft(viewer, group, input.draftId);
    const asked = await databaseNow(this.db);
    const { visibility } = input;
    const made = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'POST',
        `/groups/${this.groups.slugOf(group)}/posts`,
        remoteGroupPostSchema,
        {
          ...sent,
          draft,
          content: input.content,
          visibility: visibility === 'followers' ? 'members' : visibility,
          pinned: input.pinned,
        },
        sent.media.some(({ video }) => video)
          ? VIDEOS_TIMEOUT_MS
          : PICTURES_TIMEOUT_MS,
      ),
    );
    const kept = await this.wallPosts.keep(
      group,
      {
        ...made,
        visibility:
          made.visibility === 'members' ? 'followers' : made.visibility,
      },
      new Budget(),
      asked,
      own,
    );
    if (!kept) throw this.groups.unreachable(group);
    return kept;
  }

  /** Comments on the post on its group's server; the comment, kept here, and what that server says of it. */
  async comment(
    viewer: Viewer,
    post: Post,
    input: CreateCommentInput,
  ): Promise<CommentThere> {
    const group = await this.groups.wallOf(post);
    const { own, ...sent } = await this.outgoing(viewer, group, input);
    const answered =
      input.replyTo &&
      (await this.db.manager.findOneBy(Post, {
        id: input.replyTo,
        replyToPostId: post.id,
        deletedAt: IsNull(),
      }));
    if (input.replyTo && !answered) throw postNotFound();
    const draft = await this.draft(viewer, group, input.draftId);
    const made = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'POST',
        '/posts/comments',
        remoteCommentSchema,
        {
          ...sent,
          draft,
          uri: post.uri,
          replyTo: answered ? answered.uri : undefined,
          content: input.content,
        },
        PICTURES_TIMEOUT_MS,
      ),
    );
    const kept = await this.groups.keepComment(
      group,
      post,
      made,
      new Budget(),
      { own },
    );
    if (!kept) throw this.groups.unreachable(group);
    return this.groups.commentThere(kept, made, new Budget());
  }

  /** New words for a post or comment, there, then here. */
  async edit(viewer: Viewer, post: Post, content: string): Promise<void> {
    const group = await this.groups.wallOf(post);
    await this.ready(group);
    const made = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'PATCH',
        `/posts?uri=${encodeURIComponent(post.uri)}`,
        remoteGroupPostSchema,
        { content },
      ),
    );
    await this.db.manager.update(
      Post,
      { id: post.id, deletedAt: IsNull() },
      {
        contentSource: content,
        contentHtml: content ? renderPlainText(content) : '',
        editedAt: notLater(made.editedAt),
      },
    );
  }

  /**
   * Deletes a post or comment there, then here: here alone when it is gone
   * there already (its Delete was lost). That is a 404 to someone who may
   * read it: anyone, or, for members, one who still is (`act()` read their
   * membership again).
   */
  async remove(viewer: Viewer, post: Post): Promise<void> {
    const group = await this.groups.wallOf(post);
    await this.ready(group);
    await this.groups
      .act(viewer, group, () =>
        this.groups.call(
          viewer,
          group,
          'DELETE',
          `${post.replyToPostId ? '/comments' : '/posts'}?uri=${encodeURIComponent(post.uri)}`,
          null,
        ),
      )
      .catch(async (error: unknown) => {
        const gone =
          error instanceof AppException &&
          error.errorCode === 'POST_NOT_FOUND' &&
          (post.visibility === 'public' ||
            (await this.db.manager.existsBy(GroupMember, {
              groupActorId: group.id,
              memberActorId: viewer.actorId,
              status: 'active',
            })));
        if (!gone) throw error;
      });
    await this.db.transaction((manager) => deletePost(manager, post));
  }

  /** Pins a post there, or unpins it: kept there alone. */
  async pin(viewer: Viewer, post: Post, pinned: boolean): Promise<void> {
    const group = await this.groups.wallOf(post);
    await this.ready(group);
    await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        pinned ? 'PUT' : 'DELETE',
        `/posts/pin?uri=${encodeURIComponent(post.uri)}`,
        remoteGroupPostSchema,
      ),
    );
  }

  /** Reacts to a comment there, or, without an emoji, takes the reaction back; its reactions there now. */
  async react(
    viewer: Viewer,
    comment: Post,
    emoji: string | null,
  ): Promise<ReactionsView> {
    const group = await this.groups.wallOf(comment);
    const { reactions } = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        emoji ? 'PUT' : 'DELETE',
        `/comments/reaction?uri=${encodeURIComponent(comment.uri)}`,
        remoteReactionsAnswerSchema,
        emoji ? { emoji } : undefined,
      ),
    );
    return reactionsFrom(reactions);
  }

  /** A 403 for a server that takes comments of words alone. */
  async ready(group: Actor): Promise<void> {
    if (!(await this.takesAll(group)))
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'errors.http.forbidden',
      );
  }

  /** The draft's id, recorded before it is sent (RelayedWrites). */
  private async draft(
    viewer: Viewer,
    group: Actor,
    draftId: string = newId(),
  ): Promise<string> {
    await this.relayed.sending({
      actorId: viewer.actorId,
      groupActorId: group.id,
      draftId,
    });
    return draftId;
  }

  /**
   * Whom it is written as, by uri, and its pictures or sticker by their
   * addresses here: the person's own uploads, and stickers they may send.
   * A sticker unknown here is one of the group's: its server says.
   */
  private async outgoing(
    viewer: Viewer,
    group: Actor,
    {
      as,
      mediaIds,
      stickerId,
    }: Pick<CreatePostInput, 'as' | 'mediaIds' | 'stickerId'>,
    { videos = false }: { videos?: boolean } = {},
  ): Promise<Outgoing> {
    const { actorId: ownerActorId } = viewer;
    const sent = {
      as: as === undefined ? undefined : await this.uriOf(group, as),
      media: [],
    };
    if (stickerId) {
      if (!(await this.db.manager.existsBy(Sticker, { id: stickerId })))
        return {
          ...sent,
          sticker: { id: stickerId },
          own: {
            ownerActorId,
            mediaIds: [],
            stickerMediaId: await this.groupStickers.copyOf(
              group.id,
              stickerId,
            ),
          },
        };
      await this.stickers.checkSend(this.db.manager, viewer, stickerId);
      const { url, caption } = await this.stickers.image(stickerId);
      return {
        ...sent,
        sticker: { url, alt: caption },
        own: { ownerActorId, mediaIds: [], stickerId },
      };
    }
    await this.db.transaction((manager) =>
      this.media.claim(
        manager,
        viewer.actorId,
        mediaIds,
        videos ? POST_MEDIA_KINDS : 'post_image',
      ),
    );
    const images = await this.media.images(mediaIds);
    return {
      ...sent,
      media: mediaIds.flatMap((id) => {
        const image = images.get(id);
        return image
          ? [{ url: image.url, alt: image.altText, video: image.video?.url }]
          : [];
      }),
      own: { ownerActorId, mediaIds },
    };
  }

  /** The uri of the group, or of a persona on its server, known here as `actorId`. */
  private async uriOf(group: Actor, actorId: string): Promise<string> {
    const actor = await this.db.manager.findOneBy(Actor, { id: actorId });
    if (!actor || !ofServer(group, actor.uri))
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'CANNOT_POST_AS',
        'errors.personas.cannotPostAs',
      );
    return actor.uri;
  }
}
