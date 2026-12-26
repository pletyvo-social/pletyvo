import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Outbox } from '@nestjs/outbox';
import { DataSource, In, IsNull, type EntityManager } from 'typeorm';
import type { Env } from '../config/env.schema.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { postChange } from '../federation/federation-outbox.js';
import { MediaService } from '../media/media.service.js';
import { MediaCleanup } from '../media/media.cleanup.js';
import { Media } from '../media/media.entity.js';
import { ModerationAction } from '../moderation/moderation-action.entity.js';
import { Post } from '../posts/post.entity.js';
import { friendIdsSql } from '../posts/post-visibility.js';
import type { Viewer } from '../common/viewer.js';
import { ProfilePolicy } from '../profiles/profile.policy.js';
import type { ProfileVisibility } from '../profiles/profile-options.js';
import type { User } from '../users/user.entity.js';
import { Sticker, StickerPack, StickerCollection } from './sticker.entity.js';
import type { PackInput } from './sticker.schemas.js';
import type { PackView, StickerView } from './sticker.views.js';

const missing = () =>
  new AppException(404, 'STICKER_NOT_FOUND', 'errors.http.notFound');
const denied = () =>
  new AppException(403, 'FORBIDDEN', 'errors.http.forbidden');
const invalid = () =>
  new AppException(400, 'INVALID_PACK', 'errors.http.badRequest');
type Row = Omit<PackView, 'stickers' | 'available' | 'canEdit'> & {
  role: string | null;
  friend: boolean;
  ownerId: string;
  profileVisibility: ProfileVisibility;
};
const profilePolicy = new ProfilePolicy();
function permissions(row: Row, viewer: Viewer | undefined) {
  const {
    mine,
    role,
    friend,
    visibility,
    ownerId,
    profileVisibility,
    deleted,
  } = row;
  const profileVisible = profilePolicy.view(
    viewer ?? null,
    { actorId: ownerId, profileVisibility },
    friend,
  );
  const available =
    !deleted &&
    (mine ||
      (visibility === 'members'
        ? !!role
        : visibility === 'friends'
          ? friend
          : visibility === 'public' && profileVisible));
  return {
    available,
    canEdit:
      available &&
      (mine || (visibility === 'members' && !!role && role !== 'member')),
  };
}
/** What `StickersService.sent()` knows a post's sticker by; '' for none. */
export const sentStickerOf = (
  post: Pick<Post, 'stickerId' | 'stickerMediaId'>,
): string => post.stickerId ?? post.stickerMediaId ?? '';

@Injectable()
export class StickersService {
  constructor(
    private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly media: MediaService,
    private readonly cleanup: MediaCleanup,
    private readonly config: ConfigService<Env, true>,
    private readonly activity: ActivityLog,
    private readonly outbox: Outbox<EntityManager>,
  ) {}
  get limit() {
    return this.config.get('STICKER_PACK_MAX_STICKERS', { infer: true });
  }

  // A single snapshot of membership, friendship and collection order for all candidates.
  private async rows(
    m: EntityManager,
    user: Viewer | undefined,
    where: string,
    value: string | null,
  ) {
    const rows: Row[] = await m.query(
      `SELECT p.id,p.name,p.visibility,a.username AS owner,
 p.deleted_at IS NOT NULL AS deleted,coalesce(p.owner_actor_id=$1,false) AS mine,
 c.pack_id IS NOT NULL AS "inCollection",gm.role,
 a.id AS "ownerId",ps.profile_visibility AS "profileVisibility",
 p.owner_actor_id IN (${friendIdsSql('viewer').replaceAll(':viewer', '$1')}) AS friend
 FROM sticker_packs p JOIN actors a ON a.id=p.owner_actor_id
 LEFT JOIN profile_settings ps ON ps.actor_id=a.id
 LEFT JOIN sticker_collections c ON c.actor_id=$1 AND c.pack_id=p.id
 LEFT JOIN group_members gm ON gm.group_actor_id=a.id AND gm.member_actor_id=$1 AND gm.status='active'
 WHERE ${where} ORDER BY coalesce(p.visibility='members' AND p.owner_actor_id::text=$2::text,false) DESC, c.position NULLS FIRST,p.created_at,p.id`,
      [user?.actorId ?? null, value],
    );
    return rows.map((row) => {
      const { id, mine, visibility, deleted, inCollection } = row;
      const rights = permissions(row, user);
      return {
        id,
        mine,
        visibility,
        deleted,
        inCollection,
        ...rights,
        name: rights.available ? row.name : '',
        owner:
          rights.available || row.visibility === 'members' ? row.owner : '',
      };
    });
  }
  private async images(items: Sticker[]) {
    const media = await this.media.images(items.map((s) => s.mediaId));
    const result = new Map<string, StickerView & { packId: string }>();
    for (const s of items) {
      const image = media.get(s.mediaId);
      if (image)
        result.set(s.id, {
          ...image,
          id: s.id,
          packId: s.packId,
          caption: s.caption,
          altText: s.caption,
        });
    }
    return result;
  }
  /** The stickers of these posts, by `sentStickerOf()` of each. */
  async sent(posts: Post[]): Promise<Map<string, StickerView>> {
    const ids = posts.flatMap((p) => (p.stickerId ? [p.stickerId] : []));
    const found = new Map<string, StickerView>(
      ids.length
        ? await this.images(
            await this.db.manager.findBy(Sticker, { id: In(ids) }),
          )
        : [],
    );
    const copies = await this.media.images(
      posts.map((p) => p.stickerMediaId ?? null),
    );
    for (const [id, image] of copies)
      found.set(id, { ...image, packId: null, caption: image.altText });
    return found;
  }
  async image(id: string) {
    const item = await this.db.manager.findOneBy(Sticker, { id });
    const image = item && (await this.images([item])).get(id);
    if (!image) throw missing();
    return image;
  }
  async list(
    user: Viewer | undefined,
    scope: 'profile' | 'group' | 'mine' | 'picker' | 'one',
    value?: string,
  ) {
    if (scope !== 'one' && value) {
      value =
        scope === 'profile' && value.toLowerCase() === 'me'
          ? user?.actorId
          : (await this.actors.findLocal(value))?.id;
    }
    const filters = {
      profile: "p.owner_actor_id=$2::text::uuid AND p.visibility='public'",
      group: "p.owner_actor_id=$2::text::uuid AND p.visibility='members'",
      mine: '(p.owner_actor_id=$1 OR c.pack_id IS NOT NULL)',
      picker:
        "(p.owner_actor_id=$1 OR c.pack_id IS NOT NULL OR (p.owner_actor_id=$2::text::uuid AND p.visibility='members'))",
      one: 'p.id=$2::text::uuid',
    };
    const rows = (
      await this.rows(this.db.manager, user, filters[scope], value ?? null)
    ).filter(
      (r) =>
        scope === 'one' || (!r.deleted && (scope === 'mine' || r.available)),
    );
    const ids = rows.filter((r) => r.available).map((r) => r.id);
    const items = ids.length
      ? await this.db.manager.find(Sticker, {
          where: { packId: In(ids), removedAt: IsNull() },
          order: { position: 'ASC' },
        })
      : [];
    const byPack = new Map<string, StickerView[]>();
    for (const item of (await this.images(items)).values()) {
      if (!byPack.has(item.packId)) byPack.set(item.packId, []);
      byPack.get(item.packId)!.push(item);
    }
    return {
      limit: this.limit,
      packs: rows.map((row) => ({
        ...row,
        stickers: byPack.get(row.id) ?? [],
      })),
    };
  }
  async one(user: User | undefined, id: string) {
    const [pack] = (await this.list(user, 'one', id)).packs;
    if (!pack) throw missing();
    return pack;
  }
  async checkSend(m: EntityManager, user: Viewer, id?: string) {
    if (!id) return;
    const [row] = await this.rows(
      m,
      user,
      'p.id IN (SELECT pack_id FROM stickers WHERE id=$2::text::uuid AND removed_at IS NULL FOR SHARE)',
      id,
    );
    // Someone of another server sends those of their groups here; their own
    // packs are on their server, and come as pictures.
    if (!row?.available || (!user.id && row.visibility !== 'members'))
      throw denied();
  }
  private async lock(m: EntityManager, user: User, id: string) {
    await m.query('SELECT id FROM sticker_packs WHERE id=$1 FOR UPDATE', [id]);
    const [pack] = await this.rows(m, user, 'p.id=$2::text::uuid', id);
    if (!pack) throw missing();
    return pack;
  }
  async save(user: User, input: PackInput, existing?: string, group?: string) {
    const id = existing ?? newId();
    const { name, stickers } = input;
    if (this.limit && stickers.length > this.limit)
      throw new AppException(400, 'PACK_FULL', 'errors.media.packFull');
    const keys = stickers.map((s) => s.id ?? s.mediaId);
    if (new Set(keys).size !== keys.length) throw invalid();
    const owner = await this.db.transaction(async (m) => {
      let ownerActorId = user.actorId;
      if (existing) {
        const pack = await this.lock(m, user, id);
        if (!pack.canEdit) throw denied();
        if (pack.visibility === 'members') {
          group = pack.owner;
          ownerActorId = (await m.findOneByOrFail(StickerPack, { id }))
            .ownerActorId;
        }
      } else if (group) {
        const [member]: { id: string }[] = await m.query(
          `SELECT a.id FROM actors a JOIN group_members gm ON gm.group_actor_id=a.id WHERE lower(a.username)=lower($1) AND coalesce(a.domain,'')='' AND gm.member_actor_id=$2 AND gm.status='active' AND gm.role IN ('owner','admin','moderator')`,
          [group, user.actorId],
        );
        if (!member) throw denied();
        ownerActorId = member.id;
      }
      if (group && input.visibility) throw invalid();
      const visibility = group ? 'members' : input.visibility;
      if (!visibility) throw invalid();
      if (existing)
        await m.update(StickerPack, id, {
          name,
          visibility,
          updatedAt: new Date(),
        });
      else await m.insert(StickerPack, { id, ownerActorId, name, visibility });
      const fresh = stickers.flatMap((s) => (s.mediaId ? [s.mediaId] : []));
      await this.media.claim(m, user.actorId, fresh, 'sticker', {
        exclusive: true,
      });
      if (fresh.length && (await m.existsBy(Sticker, { mediaId: In(fresh) })))
        throw invalid();
      const live = await m.findBy(Sticker, { packId: id, removedAt: IsNull() });
      const keep = new Set(stickers.map((s) => s.id));
      const removed = live.filter((s) => !keep.has(s.id));
      if (removed.length)
        await m.update(
          Sticker,
          { id: In(removed.map((s) => s.id)) },
          { removedAt: new Date() },
        );
      const additions: Sticker[] = [];
      const current = new Map(live.map((s) => [s.id, s]));
      for (const [position, s] of stickers.entries()) {
        const caption = s.caption ?? null;
        if (s.id) {
          const old = current.get(s.id);
          if (!old) throw invalid();
          if (old.position !== position || old.caption !== caption)
            await m.update(Sticker, s.id, { position, caption });
        } else
          additions.push(
            m.create(Sticker, {
              id: newId(),
              mediaId: s.mediaId,
              packId: id,
              caption,
              position,
            }),
          );
      }
      if (additions.length) await m.insert(Sticker, additions);
      return ownerActorId;
    });
    this.activity.record(
      existing ? 'sticker_pack.updated' : 'sticker_pack.created',
      {
        userId: user.id,
        actorId: user.actorId,
        packId: id,
        ...(group ? { groupId: owner } : {}),
      },
    );
    return this.one(user, id);
  }
  async remove(user: User, id: string) {
    await this.db.transaction(async (m) => {
      if (!(await this.lock(m, user, id)).canEdit) throw denied();
      await m.update(StickerPack, id, { deletedAt: new Date() });
    });
    this.activity.record('sticker_pack.deleted', {
      actorId: user.actorId,
      packId: id,
    });
  }
  async collection(user: User, id: string, add: boolean) {
    const actorId = user.actorId;
    await this.db.transaction(async (m) => {
      await m.query('SELECT id FROM actors WHERE id=$1 FOR UPDATE', [actorId]);
      const pack = await this.lock(m, user, id);
      if (add) {
        if (!pack.available || pack.mine) throw denied();
        await m.query(
          'INSERT INTO sticker_collections(actor_id,pack_id,position) SELECT $1,$2,coalesce(max(position),-1)+1 FROM sticker_collections WHERE actor_id=$1 ON CONFLICT DO NOTHING',
          [actorId, id],
        );
      } else await m.delete(StickerCollection, { actorId, packId: id });
    });
    this.activity.record(
      add ? 'sticker_pack.collected' : 'sticker_pack.uncollected',
      { actorId, packId: id },
    );
  }
  async reorder(user: User, ids: string[]) {
    if (new Set(ids).size !== ids.length) throw invalid();
    await this.db.transaction(async (m) => {
      await m.query('SELECT id FROM actors WHERE id=$1 FOR UPDATE', [
        user.actorId,
      ]);
      const current: { pack_id: string }[] = await m.query(
        'SELECT c.pack_id FROM sticker_collections c JOIN sticker_packs p ON p.id=c.pack_id WHERE c.actor_id=$1 AND p.deleted_at IS NULL FOR SHARE OF p',
        [user.actorId],
      );
      const requested = new Set(ids);
      if (
        current.length !== ids.length ||
        current.some((row) => !requested.has(row.pack_id))
      )
        throw invalid();
      await m.query(
        'UPDATE sticker_collections c SET position=i.pos-1 FROM unnest($2::uuid[]) WITH ORDINALITY i(id,pos) WHERE c.actor_id=$1 AND c.pack_id=i.id',
        [user.actorId, ids],
      );
    });
    this.activity.record('sticker_pack.reordered', { actorId: user.actorId });
  }
  async takedown(
    user: User,
    id: string,
    single: boolean,
    reason?: string | null,
  ) {
    const { keys, packId } = await this.db.transaction(async (m) => {
      const packId = single ? (await m.findOneBy(Sticker, { id }))?.packId : id;
      if (!packId) throw missing();
      const pack = await m.findOne(StickerPack, {
        where: { id: packId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pack) throw missing();
      const items = await m.find(Sticker, {
        where: single ? { id } : { packId },
        relations: { media: true },
        lock: { mode: 'pessimistic_write', tables: ['stickers'] },
      });
      if (single && !items.length) throw missing();
      const posts: Pick<Post, 'id' | 'replyToPostId'>[] = await m.query(
        `
        WITH changed AS (
          UPDATE posts SET sticker_id=NULL,
            edited_at=greatest(clock_timestamp(), coalesce(edited_at,created_at)+interval '1 millisecond')
          WHERE sticker_id=ANY($1::uuid[]) AND deleted_at IS NULL
          RETURNING id,reply_to_post_id
        )
        SELECT id,reply_to_post_id AS "replyToPostId" FROM changed
        ORDER BY coalesce(reply_to_post_id,id),id`,
        [items.map((s) => s.id)],
      );
      // The outbox locks one key per parent. Always visit those keys in order.
      if (single) await m.delete(Sticker, id);
      else await m.delete(StickerPack, packId);
      if (items.length)
        await m.delete(Media, { id: In(items.map((s) => s.mediaId)) });
      for (const post of posts)
        await this.outbox.add(m, postChange(post, 'sticker_removed'));
      await m.insert(ModerationAction, {
        id: newId(),
        targetActorId: pack.ownerActorId,
        moderatorActorId: user.actorId,
        action: single ? 'takedown_sticker' : 'takedown_sticker_pack',
        reason: reason ?? null,
      });
      const keys = items.flatMap((s) =>
        s.media?.storageKey ? [s.media.storageKey] : [],
      );
      await this.cleanup.queue(m, keys);
      return { keys, packId };
    });
    this.outbox.notify();
    this.activity.record(
      single ? 'sticker.taken_down' : 'sticker_pack.taken_down',
      { actorId: user.actorId, packId, stickerId: single ? id : undefined },
    );
    await this.cleanup.flush(keys);
  }
}
