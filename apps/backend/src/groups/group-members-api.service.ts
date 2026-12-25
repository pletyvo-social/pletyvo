import { AuthorizationService } from '@nestjs/authorization';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import type { Viewer } from '../common/viewer.js';
import { GroupPeers } from '../federation/group-peers.js';
import { RelayedWrites } from '../federation/relayed-writes.js';
import { Budget, inTurns } from '../federation/relay-budget.js';
import { RemotePictures } from '../federation/remote-pictures.js';
import { SignerLimits } from '../rate-limit/signer-limits.js';
import { StickersService } from '../stickers/stickers.service.js';
import type { PictureKind } from '../media/media-options.js';
import type { ImageView } from '../media/media.views.js';
import { Post } from '../posts/post.entity.js';
import { reactionsOfMany } from '../posts/post-reactions.js';
import type { PageQuery } from '../posts/post.schemas.js';
import type { CommentView, PostView } from '../posts/post.views.js';
import { AlreadyWritten, PostsService } from '../posts/posts.service.js';
import type { DeletePersonaQuery } from '../personas/persona.schemas.js';
import type { PersonaView } from '../personas/persona.views.js';
import {
  personaNotFound,
  PersonasService,
} from '../personas/personas.service.js';
import { cannotPostAs } from '../personas/post-as.js';
import type { ActorSummary, WrittenBy } from '../profiles/profile.views.js';
import type {
  RemoteCommentInput,
  RemoteGroupEdit,
  RemotePersonaEdit,
  RemotePersonaInput,
  RemotePostInput,
  SentMedium,
  SentPicture,
} from './group-members-api.schemas.js';
import type {
  RemoteActor,
  RemoteComment,
  RemoteCommentPage,
  RemoteGroupCard,
  RemoteGroupPost,
  RemoteGroupPostPage,
  RemoteIdentities,
  RemoteImage,
  RemoteLikes,
  RemoteMember,
  RemoteMemberPage,
  RemotePersona,
  RemotePostStates,
  RemoteReactions,
  RemoteReactorPage,
  RemoteMembership,
  RemoteReactionsAnswer,
  RemoteStickerPacks,
  RemoteWrittenBy,
} from './group-members-api.views.js';
import type { GroupMember } from './group-member.entity.js';
import { GroupMembersService } from './group-members.service.js';
import type { MemberStatus } from './group-options.js';
import { GroupPolicy } from './group.policy.js';
import type {
  InviteInput,
  MembersQuery,
  UpdateMemberInput,
} from './group.schemas.js';
import type { MemberView } from './group.views.js';
import { GroupsService } from './groups.service.js';

const postNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'POST_NOT_FOUND',
    'errors.posts.notFound',
  );

const notAMember = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'NOT_A_MEMBER',
    'errors.groups.notAMember',
  );

/** Pictures of one post copied at once, and how long all of them may take. */
const PICTURES_AT_ONCE = 4;
const PICTURES_BUDGET_MS = 15_000;
/** The same with videos: that server's worker waits, not a person. */
const VIDEOS_BUDGET_MS = 4 * 60_000;

/** A person of another server, as the rules here see them: no local account. */
export const viewerOf = (signer: Actor): Viewer => ({
  id: null,
  actorId: signer.id,
});

/**
 * What a group here answers a person of another Pletyvo server, through
 * their server (GroupMembersApiController): the same rules, services and
 * per-viewer answers as for someone signed in here (GroupsService,
 * GroupMembersService, PostsService, with a Viewer of no local account),
 * in the shapes of group-members-api.views.ts. Only groups, and posts and
 * comments on a group's wall; the counts and comments of posts on a
 * person's wall here too (read only), which the API for people
 * (PeopleApiController) leaves to these routes.
 */
@Injectable()
export class GroupMembersApiService {
  constructor(
    private readonly groups: GroupsService,
    private readonly members: GroupMembersService,
    private readonly posts: PostsService,
    private readonly peers: GroupPeers,
    private readonly actors: ActorsService,
    private readonly pictures: RemotePictures,
    private readonly stickers: StickersService,
    private readonly personas: PersonasService,
    private readonly limits: SignerLimits,
    private readonly relayed: RelayedWrites,
    private readonly authorization: AuthorizationService,
    @InjectRepository(Post) private readonly rows: Repository<Post>,
  ) {}

  async card(signer: Actor, slug: string): Promise<RemoteGroupCard> {
    const view = await this.groups.view(slug, viewerOf(signer));
    // The row, for its id and revision: the app's view has neither.
    const membership = await this.groups.membershipOf(view.id, signer.id);
    return {
      slug: view.slug,
      handle: view.handle,
      uri: view.url,
      name: view.name,
      description: view.description,
      rules: view.rules,
      topics: view.topics,
      joinPolicy: view.joinPolicy,
      postPolicy: view.postPolicy,
      personasAllowed: view.personasAllowed,
      membersWriteAsGroup: view.membersWriteAsGroup,
      membersHidden: view.membersHidden,
      hiddenFromSearch: view.hiddenFromSearch,
      accent: view.appearance.accent,
      coverPattern: view.appearance.coverPattern,
      avatar: remoteImageOf(view.appearance.avatar),
      cover: remoteImageOf(view.appearance.cover),
      counts: view.counts,
      membership: membership && remoteMembershipOf(membership),
      permissions: {
        comment: membership?.status === 'active',
        post: view.permissions.post,
        writeAsGroup: view.permissions.writeAsGroup,
        seeMembers: view.permissions.seeMembers,
        edit: view.permissions.edit,
        moderate: view.permissions.moderate,
      },
    };
  }

  /** Changes the group, as its admins and owners may; its pictures are copied here first. */
  async update(
    signer: Actor,
    slug: string,
    { avatar, cover, ...input }: RemoteGroupEdit,
  ): Promise<RemoteGroupCard> {
    const viewer = viewerOf(signer);
    if (avatar || cover) {
      // Before anything is fetched for them; checked again with the change.
      const { actor: group } = await this.groups.find(slug);
      await this.authorization.authorize(
        GroupPolicy,
        'edit',
        viewer,
        await this.groups.roleOf(group.id, signer.id),
      );
    }
    const mediaId = async (
      picture: SentPicture | null | undefined,
      kind: PictureKind,
    ) => picture && (await this.copies(signer, [picture], kind))[0];
    const [avatarMediaId, coverMediaId] = await Promise.all([
      mediaId(avatar, 'avatar'),
      mediaId(cover, 'cover'),
    ]);
    await this.groups.update(viewer, slug, {
      ...input,
      avatarMediaId,
      coverMediaId,
    });
    return this.card(signer, slug);
  }

  /** Invites someone, by their whole address: of here, the asking server or a third. */
  async invite(
    signer: Actor,
    slug: string,
    input: InviteInput,
  ): Promise<RemoteMember> {
    await this.limits.lookups(signer);
    try {
      return member(await this.members.invite(viewerOf(signer), slug, input));
    } catch (error) {
      // The invited person's server is silent, not this one, which a 5xx
      // would say to the asking server.
      if (
        error instanceof AppException &&
        error.errorCode === 'SERVER_UNREACHABLE'
      )
        throw new AppException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'SERVER_UNREACHABLE',
          'errors.search.serverUnreachable',
        );
      throw error;
    }
  }

  /** Approves, bans or gives a role to someone in the group's lists. */
  async updateMember(
    signer: Actor,
    slug: string,
    handle: string,
    input: UpdateMemberInput,
  ): Promise<RemoteMember> {
    return member(
      await this.members.update(viewerOf(signer), slug, handle, input),
    );
  }

  removeMember(
    signer: Actor,
    slug: string,
    handle: string,
    expect?: MemberStatus,
  ): Promise<void> {
    return this.members.remove(viewerOf(signer), slug, handle, expect);
  }

  async wall(
    signer: Actor,
    slug: string,
    page: PageQuery,
  ): Promise<RemoteGroupPostPage> {
    const { actor } = await this.groups.find(slug);
    const found = await this.posts.wall(
      actor.username!,
      viewerOf(signer),
      page,
    );
    return {
      items: await this.named(signer, found.items.map(post)),
      nextCursor: found.nextCursor,
    };
  }

  async memberList(
    signer: Actor,
    slug: string,
    query: MembersQuery,
  ): Promise<RemoteMemberPage> {
    const found = await this.members.list(slug, viewerOf(signer), query);
    return {
      items: found.items.map(member),
      nextCursor: found.nextCursor,
    };
  }

  /**
   * Joins, asks to join or accepts an invitation, as the group's join
   * policy says; only for a server that takes group members.
   */
  async join(signer: Actor, slug: string): Promise<RemoteMembership> {
    // Only a server that says it can't: a silent one just signed this.
    if (!signer.domain || (await this.peers.status(signer.domain)) === 'no') {
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'REMOTE_GROUPS_UNSUPPORTED',
        'errors.groups.remoteUnsupported',
      );
    }
    return remoteMembershipOf(
      await this.members.joined(viewerOf(signer), slug),
    );
  }

  leave(
    signer: Actor,
    slug: string,
    expect?: 'active' | 'pending' | 'invited',
  ): Promise<void> {
    return this.members.leave(viewerOf(signer), slug, expect);
  }

  /**
   * Counts and the asking person's like, of the posts among `uris` they may
   * read: those on a group's or a person's wall here (`onSharedWall`), in
   * a few queries for all of them; with how many of the comments people
   * of the asking server wrote (`commentsFromServerOf()`).
   */
  async states(signer: Actor, uris: string[]): Promise<RemotePostStates> {
    const found = await this.rows.find({
      where: { uri: In(uris), replyToPostId: IsNull(), deletedAt: IsNull() },
    });
    const walls = new Map(
      (
        await this.rows.manager.findBy(Actor, {
          id: In([...new Set(found.map((row) => row.wallActorId))]),
          type: In(['group', 'person']),
          domain: IsNull(),
        })
      ).map((actor) => [actor.id, actor]),
    );
    const shared = found.filter((row) =>
      sharedOn(walls.get(row.wallActorId), row, { people: true }),
    );
    const ids = shared.map((row) => row.id);
    const [states, fromThere] = await Promise.all([
      this.posts.statesOf(viewerOf(signer), ids),
      this.commentsFromServerOf(signer, ids),
    ]);
    return {
      items: shared.flatMap((row) => {
        const state = states.get(row.id);
        return state
          ? [
              {
                uri: row.uri,
                likes: state.likes.count,
                comments: state.comments,
                liked: state.likes.liked,
                commentsFromAskingServer: fromThere.get(row.id) ?? 0,
                ...(walls.get(row.wallActorId)?.type === 'group' && {
                  ...mayDo(state),
                  pinned: state.pinned,
                }),
              },
            ]
          : [];
      }),
    };
  }

  /**
   * Live comments under each of the posts `postIds` written by people of
   * the server of `signer`, by post id: counted as `statesOf()` counts
   * comments. Theirs of a person's post come here over ActivityPub, so
   * their server counts its own as it keeps them (one on its way here, or
   * its Delete, isn't here yet) and the rest as counted here.
   */
  private async commentsFromServerOf(
    signer: Actor,
    postIds: string[],
  ): Promise<Map<string, number>> {
    if (postIds.length === 0 || signer.domain === null) return new Map();
    const rows = await this.rows
      .createQueryBuilder('comment')
      .innerJoin(Actor, 'author', 'author.id = comment.authorActorId')
      .select('comment.replyToPostId', 'postId')
      .addSelect('COUNT(*)::int', 'count')
      .where('comment.replyToPostId IN (:...postIds)', { postIds })
      .andWhere('comment.deletedAt IS NULL')
      .andWhere('author.domain = :domain', { domain: signer.domain })
      .groupBy('comment.replyToPostId')
      .getRawMany<{ postId: string; count: number }>();
    return new Map(rows.map((row) => [row.postId, row.count]));
  }

  async like(signer: Actor, uri: string): Promise<RemoteLikes> {
    const row = await this.byUri(uri, { comments: true, people: false });
    const likes = await this.posts.like(viewerOf(signer), row.id);
    return { likes: likes.count, liked: likes.liked };
  }

  async unlike(signer: Actor, uri: string): Promise<RemoteLikes> {
    const row = await this.byUri(uri, { comments: true, people: false });
    const likes = await this.posts.unlike(viewerOf(signer), row.id);
    return { likes: likes.count, liked: likes.liked };
  }

  async comments(
    signer: Actor,
    uri: string,
    page: PageQuery,
  ): Promise<RemoteCommentPage> {
    const row = await this.byUri(uri, { people: true });
    const found = await this.posts.comments(row.id, viewerOf(signer), page);
    return {
      items: await this.commentsOf(signer, row, found.items),
      nextCursor: found.nextCursor,
    };
  }

  /** The reactions to a comment the asking person may read, and who gave them. */
  async reactions(
    signer: Actor,
    uri: string,
    page: PageQuery,
  ): Promise<RemoteReactorPage> {
    const row = await this.byUri(uri, { comments: true, people: true });
    if (!row.replyToPostId) throw postNotFound();
    const viewer = viewerOf(signer);
    // First: only who may read the comment learns its reactions.
    const found = await this.posts.reactors(viewer, row.id, page);
    const reactions = await this.reactionsFor(signer, [row.id]);
    return {
      reactions: reactions.get(row.id) ?? [],
      items: found.items.map((item) => ({
        actor: actor(item.actor),
        emoji: item.emoji,
      })),
      nextCursor: found.nextCursor,
    };
  }

  /** A new post of the person's on the group's wall, as themselves, a persona of theirs or the group. */
  async createPost(
    signer: Actor,
    slug: string,
    { as, visibility, media, sticker, draft, ...input }: RemotePostInput,
  ): Promise<RemoteGroupPost> {
    return this.once(
      signer,
      draft,
      async () => {
        const { actor: group } = await this.groups.find(slug);
        const { stickerCopy, ...sent } = await this.copied(
          signer,
          group.id,
          media,
          sticker,
        );
        const made = await this.posts.createOnWall(
          viewerOf(signer),
          group.username!,
          {
            ...input,
            visibility: visibility === 'members' ? 'followers' : visibility,
            as: await this.actorIdOf(as),
            ...sent,
          },
          { stickerCopy, draft },
        );
        const [view] = await this.named(signer, [post(made)]);
        return view;
      },
      async (row) => {
        if (row.replyToPostId) throw postNotFound();
        const [view] = await this.named(signer, [
          post(await this.posts.get(row.id, viewerOf(signer))),
        ]);
        return view;
      },
    );
  }

  /**
   * What a post or comment is sent with, here before it is stored: its
   * pictures (and a sticker of the asking server) copied as the person's
   * uploads, all of them or none (the media cleanup takes those left). Only
   * for an active member of the group, so nobody else has pictures fetched.
   */
  private async copied(
    signer: Actor,
    groupId: string,
    media: SentMedium[],
    sticker: RemotePostInput['sticker'],
  ): Promise<{
    mediaIds: string[];
    stickerId?: string;
    stickerCopy: string | null;
  }> {
    if (sticker && 'id' in sticker)
      return { mediaIds: [], stickerId: sticker.id, stickerCopy: null };
    const pictures = sticker ? [sticker] : media;
    if (pictures.length === 0) return { mediaIds: [], stickerCopy: null };
    if (!(await this.groups.roleOf(groupId, signer.id))) throw notAMember();
    const ids = await this.copies(
      signer,
      pictures,
      sticker ? 'sticker' : 'post_image',
    );
    return sticker
      ? { mediaIds: [], stickerCopy: ids[0] }
      : { mediaIds: ids, stickerCopy: null };
  }

  /** The pictures copied here as the person's uploads: all of them, or a 422. */
  private async copies(
    signer: Actor,
    pictures: SentMedium[],
    kind: PictureKind,
  ): Promise<string[]> {
    await this.limits.pictures(signer, pictures.length);
    const budget = new Budget(
      pictures.some(({ video }) => video)
        ? VIDEOS_BUDGET_MS
        : PICTURES_BUDGET_MS,
    );
    const copies = await inTurns(pictures, PICTURES_AT_ONCE, (picture) =>
      picture.video
        ? this.pictures.copyVideo(
            signer,
            { video: picture.video, alt: picture.alt },
            budget,
          )
        : this.pictures.copy(signer, picture, kind, budget),
    );
    const ids = copies.filter((id) => typeof id === 'string');
    if (ids.length < pictures.length)
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PICTURES_UNAVAILABLE',
        'errors.media.picturesUnavailable',
      );
    return ids;
  }

  /** Whom the person may write as in the group, besides themselves: active members only. */
  async identities(signer: Actor, slug: string): Promise<RemoteIdentities> {
    const viewer = viewerOf(signer);
    const [{ items }, { permissions }] = await Promise.all([
      this.personas.mine(viewer, slug),
      this.groups.view(slug, viewer),
    ]);
    return {
      group: permissions.writeAsGroup,
      personas: await Promise.all(items.map((view) => this.personaOf(view))),
    };
  }

  async createPersona(
    signer: Actor,
    slug: string,
    { avatar, ...input }: RemotePersonaInput,
  ): Promise<RemotePersona> {
    await this.limits.personas(signer);
    const { actor: group } = await this.groups.find(slug);
    // Nobody else has a picture fetched here.
    if (!(await this.groups.roleOf(group.id, signer.id))) throw notAMember();
    const [avatarMediaId = null] = avatar
      ? await this.copies(signer, [avatar], 'avatar')
      : [];
    return this.personaOf(
      await this.personas.create(viewerOf(signer), slug, {
        ...input,
        avatarMediaId,
      }),
    );
  }

  async persona(signer: Actor, name: string): Promise<RemotePersona> {
    return this.personaOf(await this.personas.view(name, viewerOf(signer)));
  }

  /** Changes a persona of the person's; one not theirs is a 404, as here. */
  async updatePersona(
    signer: Actor,
    name: string,
    { avatar, ...input }: RemotePersonaEdit,
  ): Promise<RemotePersona> {
    const viewer = viewerOf(signer);
    const before = await this.personas.view(name, viewer);
    if (!before.permissions.edit) throw personaNotFound();
    const [avatarMediaId = null] = avatar
      ? await this.copies(signer, [avatar], 'avatar')
      : [];
    return this.personaOf(
      await this.personas.update(viewer, name, {
        ...input,
        ...(avatar !== undefined && { avatarMediaId }),
      }),
    );
  }

  removePersona(
    signer: Actor,
    name: string,
    query: DeletePersonaQuery,
  ): Promise<void> {
    return this.personas.remove(viewerOf(signer), name, query);
  }

  private async personaOf(view: PersonaView): Promise<RemotePersona> {
    const { actor: group } = await this.groups.find(view.group.slug);
    return {
      actor: actor(view.actor),
      avatar: remoteImageOf(view.actor.avatar),
      bio: view.bio,
      accent: view.accent,
      group: {
        uri: group.uri,
        handle: view.group.handle,
        name: view.group.name,
        type: 'group',
      },
      createdAt: view.createdAt,
      deleted: view.deleted,
      writtenBy: writtenBy(view.writtenBy),
      ownerVisibleTo: view.ownerVisibleTo,
      permissions: view.permissions,
    };
  }

  /** The group's sticker packs, for its members. */
  async stickerPacks(signer: Actor, slug: string): Promise<RemoteStickerPacks> {
    const { actor: group } = await this.groups.find(slug);
    if (!(await this.groups.roleOf(group.id, signer.id))) throw notAMember();
    const { packs } = await this.stickers.list(
      viewerOf(signer),
      'group',
      group.username!,
    );
    return {
      packs: packs.map(({ id, name, stickers }) => ({
        id,
        name,
        stickers: stickers.map((item) => ({
          id: item.id,
          ...remoteImageOf(item)!,
        })),
      })),
    };
  }

  /** New words for a post or comment the person wrote. */
  async edit(
    signer: Actor,
    uri: string,
    content: string | null,
  ): Promise<RemoteGroupPost> {
    const row = await this.byUri(uri, { comments: true, people: false });
    return post(await this.posts.update(viewerOf(signer), row.id, { content }));
  }

  /** Deletes a post the person wrote, or may delete as a moderator. */
  async deletePost(signer: Actor, uri: string): Promise<void> {
    const row = await this.byUri(uri, { people: false });
    await this.posts.remove(viewerOf(signer), row.id);
  }

  async pin(
    signer: Actor,
    uri: string,
    pinned: boolean,
  ): Promise<RemoteGroupPost> {
    const row = await this.byUri(uri, { people: false });
    return post(await this.posts.pin(viewerOf(signer), row.id, pinned));
  }

  /** Reacts to a comment, or, without an emoji, takes the reaction back. */
  async react(
    signer: Actor,
    uri: string,
    emoji: string | null,
  ): Promise<RemoteReactionsAnswer> {
    const row = await this.byUri(uri, { comments: true, people: false });
    const viewer = viewerOf(signer);
    if (emoji) await this.posts.react(viewer, row.id, emoji);
    else await this.posts.unreact(viewer, row.id);
    const reactions = await this.reactionsFor(signer, [row.id]);
    return { reactions: reactions.get(row.id) ?? [] };
  }

  async comment(
    signer: Actor,
    { uri, replyTo, as, content, media, sticker, draft }: RemoteCommentInput,
  ): Promise<RemoteComment> {
    return this.once(
      signer,
      draft,
      async () => {
        const row = await this.byUri(uri, { people: false });
        // Whether it is under that post, createComment() says.
        const answered =
          replyTo &&
          (await this.byUri(replyTo, { comments: true, people: false }));
        const { stickerCopy, ...sent } = await this.copied(
          signer,
          row.wallActorId,
          media,
          sticker,
        );
        const made = await this.posts.createComment(
          viewerOf(signer),
          row.id,
          {
            content,
            replyTo: answered ? answered.id : undefined,
            as: await this.actorIdOf(as),
            ...sent,
          },
          { stickerCopy, draft },
        );
        const [view] = await this.commentsOf(signer, row, [made]);
        return view;
      },
      async (row) => {
        const parent = await this.byUri(uri, { people: false });
        if (row.replyToPostId !== parent.id) throw postNotFound();
        const [view] = await this.commentsOf(signer, parent, [
          await this.posts.getComment(row.id, viewerOf(signer)),
        ]);
        return view;
      },
    );
  }

  /**
   * Writes what the person's server names `draft` once: one stored already
   * (its answer was lost, or it is being stored by a request at the same
   * time) is answered as it is now; deleted since, it is a 404.
   */
  private async once<T>(
    signer: Actor,
    draft: string | undefined,
    write: () => Promise<T>,
    read: (row: Post) => Promise<T>,
  ): Promise<T> {
    const again = async () => {
      const uri = draft && (await this.relayed.written(signer.id, draft));
      return uri
        ? read(await this.byUri(uri, { comments: true, people: false }))
        : null;
    };
    const before = await again();
    if (before) return before;
    try {
      return await write();
    } catch (error) {
      const now = error instanceof AlreadyWritten && (await again());
      if (now) return now;
      throw error;
    }
  }

  /** The posts, each with the draft the asking person's server sent it as, when one did. */
  private async named(
    signer: Actor,
    posts: RemoteGroupPost[],
  ): Promise<RemoteGroupPost[]> {
    const drafts = await this.relayed.draftsOf(
      signer,
      posts.map(({ uri }) => uri),
    );
    return posts.map((item) => ({ ...item, draft: drafts.get(item.uri) }));
  }

  /** Deletes a comment the asking person wrote (or may delete, as a moderator could). */
  async deleteComment(signer: Actor, uri: string): Promise<void> {
    const row = await this.rows.findOneBy({
      uri,
      replyToPostId: Not(IsNull()),
      deletedAt: IsNull(),
    });
    if (!row || !(await this.onSharedWall(row, { people: false })))
      throw postNotFound();
    await this.posts.remove(viewerOf(signer), row.id);
  }

  /**
   * A live post (or, when `comments`, a comment too) here, by its
   * ActivityPub id, on a group's wall, or on a person's too when `people`
   * (what is only read); a 404 otherwise.
   */
  private async byUri(
    uri: string,
    { comments = false, people }: { comments?: boolean; people: boolean },
  ): Promise<Post> {
    const row = await this.rows.findOneBy({ uri, deletedAt: IsNull() });
    if (!row || (row.replyToPostId && !comments)) throw postNotFound();
    if (!(await this.onSharedWall(row, { people }))) throw postNotFound();
    return row;
  }

  /** The id here of the persona or group `uri` names, to write as; PostAs says whether they may. */
  private async actorIdOf(
    uri: string | undefined,
  ): Promise<string | undefined> {
    if (uri === undefined) return undefined;
    const found = await this.rows.manager.findOneBy(Actor, {
      uri,
      domain: IsNull(),
    });
    if (!found) throw cannotPostAs();
    return found.id;
  }

  private async onSharedWall(
    row: Post,
    options: { people: boolean },
  ): Promise<boolean> {
    return sharedOn(await this.actors.findById(row.wallActorId), row, options);
  }

  /**
   * The reactions to each of the comments `ids`, by comment id, with how
   * many of each are of the server of `signer`: read together, so that
   * server can take its own out of the rest.
   */
  private async reactionsFor(
    signer: Actor,
    ids: string[],
  ): Promise<Map<string, RemoteReactions>> {
    const found = await reactionsOfMany(this.rows.manager, ids, signer.id, {
      shareOf: signer.domain,
    });
    return new Map(
      [...found].map(([id, { items }]) => [
        id,
        items.map(({ share = 0, ...item }) => ({
          ...item,
          fromAskingServer: share,
        })),
      ]),
    );
  }

  private async commentsOf(
    signer: Actor,
    parent: Post,
    views: CommentView[],
  ): Promise<RemoteComment[]> {
    if (views.length === 0) return [];
    // On a person's wall, comments change over ActivityPub, not through here.
    const group =
      (await this.actors.findById(parent.wallActorId))?.type === 'group';
    const uris = new Map(
      (
        await this.rows.find({
          where: {
            id: In(
              views.flatMap((view) => [
                view.id,
                ...(view.replyTo?.id ? [view.replyTo.id] : []),
              ]),
            ),
          },
          select: { id: true, uri: true },
        })
      ).map((row) => [row.id, row.uri]),
    );
    const reactions = await this.reactionsFor(
      signer,
      views.map((view) => view.id),
    );
    const drafts = await this.relayed.draftsOf(
      signer,
      views.map((view) => uris.get(view.id)!),
    );
    return views.map((view) => ({
      draft: drafts.get(uris.get(view.id)!),
      uri: uris.get(view.id)!,
      postUri: parent.uri,
      replyTo: view.replyTo?.id
        ? {
            uri: uris.get(view.replyTo.id)!,
            author: actor(view.replyTo.author),
          }
        : null,
      author: actor(view.author),
      contentHtml: view.content,
      media: (view.sticker ? [view.sticker] : view.media).map((m) =>
        remoteImageOf(m)!,
      ),
      ...(view.sticker && { sticker: true }),
      likes: view.likes.count,
      liked: view.likes.liked,
      reactions: reactions.get(view.id) ?? [],
      createdAt: view.createdAt,
      editedAt: view.editedAt,
      mine: view.author.id === signer.id,
      ...(group && {
        writtenBy: writtenBy(view.writtenBy),
        permissions: view.permissions,
      }),
    }));
  }
}

/**
 * Whether the API between servers answers for `row` (a post or comment) on
 * `wall`: a group's here, or, when `people`, a person's here, less what
 * stays on their wall (`wall_only`), which no other server is told of.
 * Who may read it is still the services' to say.
 */
function sharedOn(
  wall: Actor | null | undefined,
  row: Post,
  { people }: { people: boolean },
): boolean {
  if (!wall || wall.domain !== null) return false;
  if (wall.type === 'group') return true;
  return people && wall.type === 'person' && row.visibility !== 'wall_only';
}

/** A membership here, named so that its person's server can tell it from others. */
function remoteMembershipOf(row: GroupMember): RemoteMembership {
  return {
    id: row.id,
    revision: row.revision,
    role: row.role,
    status: row.status,
    joinedAt: row.joinedAt,
  };
}

function member(view: MemberView): RemoteMember {
  return {
    ...(view.id && { id: view.id }),
    actor: actor(view.actor),
    role: view.role,
    status: view.status,
    joinedAt: view.joinedAt,
  };
}

function actor(summary: ActorSummary): RemoteActor {
  return {
    uri: summary.url,
    handle: summary.handle ?? summary.url,
    name: summary.displayName,
    type: summary.type,
  };
}

/** A picture here, as the APIs between servers give it. */
export function remoteImageOf(view: ImageView | null): RemoteImage | null {
  return (
    view && {
      url: view.url,
      smallUrl: view.smallUrl,
      width: view.width,
      height: view.height,
      alt: view.altText ?? null,
      ...(view.video && { video: view.video.url }),
    }
  );
}

/**
 * A post here, as the APIs between servers give it, but for who reads it:
 * a group's API and a person's say that each in their own words. A share
 * says what its Note says (`said`, FederatedPosts.said()): its words and
 * the line naming the post it quotes (`quote`), or the line saying that
 * post is not available, so the asking server keeps it as it keeps the
 * Note.
 */
export function remotePostOf(
  view: PostView,
  said?: { content: string; quote: string | null },
): Omit<RemoteGroupPost, 'visibility'> {
  return {
    uri: view.url,
    author: actor(view.author),
    contentHtml: said?.content ?? view.content,
    media: (view.sticker ? [view.sticker] : view.media).map((m) =>
      remoteImageOf(m)!,
    ),
    ...(view.sticker && { sticker: true }),
    pinned: view.pinned,
    createdAt: view.createdAt,
    editedAt: view.editedAt,
    ...(said?.quote && { quote: said.quote }),
  };
}

function writtenBy(by: WrittenBy | null): RemoteWrittenBy | null {
  return by && { actor: actor(by.actor), visibleTo: by.visibleTo };
}

/** What a post on a group's wall says to the asking person alone. */
function mayDo(
  view: PostView,
): Pick<RemoteGroupPost, 'writtenBy' | 'permissions'> {
  const { edit, delete: remove, pin } = view.permissions;
  return {
    writtenBy: writtenBy(view.writtenBy),
    permissions: { edit, delete: remove, pin },
  };
}

function post(view: PostView): RemoteGroupPost {
  return {
    ...remotePostOf(view),
    ...mayDo(view),
    visibility: view.visibility === 'followers' ? 'members' : view.visibility,
  };
}
