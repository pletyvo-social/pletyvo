import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { Viewer } from '../common/viewer.js';
import { Budget, inTurns } from '../federation/relay-budget.js';
import { RemotePictures } from '../federation/remote-pictures.js';
import { MediaService } from '../media/media.service.js';
import type { PackView } from '../stickers/sticker.views.js';
import { StickersService } from '../stickers/stickers.service.js';
import { remoteStickerPacksSchema } from './group-members-api.views.js';
import { RemoteGroupsService } from './remote-groups.service.js';
import { RemoteSticker } from './remote-sticker.entity.js';

/** Stickers copied at once, and how long a request copies them. */
const COPIES_AT_ONCE = 6;
const COPIES_BUDGET_MS = 10_000;

/**
 * The sticker packs of a group on another server, for its members here:
 * read from there each time, their pictures copied here the first time, so
 * the browser never asks that server.
 */
@Injectable()
export class RemoteGroupStickers {
  constructor(
    @InjectRepository(RemoteSticker)
    private readonly copies: Repository<RemoteSticker>,
    private readonly groups: RemoteGroupsService,
    private readonly pictures: RemotePictures,
    private readonly media: MediaService,
    private readonly stickers: StickersService,
  ) {}

  /** The packs; a sticker whose picture didn't come yet is left out until it does. */
  async packs(
    viewer: Viewer,
    name: string,
  ): Promise<{ limit: number; packs: PackView[] }> {
    const group = await this.groups.group(viewer, name);
    const { packs } = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'GET',
        `/groups/${this.groups.slugOf(group)}/stickers`,
        remoteStickerPacksSchema,
      ),
    );
    const all = packs.flatMap((pack) => pack.stickers);
    const known = await this.copies.findBy({
      groupActorId: group.id,
      stickerId: In(all.map((sticker) => sticker.id)),
    });
    const mediaIds = new Map(known.map((row) => [row.stickerId, row.mediaId]));
    const budget = new Budget(COPIES_BUDGET_MS);
    await inTurns(
      all.filter((sticker) => !mediaIds.has(sticker.id)),
      COPIES_AT_ONCE,
      async (sticker) => {
        const mediaId = await this.pictures.copy(
          group,
          sticker,
          'sticker',
          budget,
        );
        if (typeof mediaId !== 'string') return;
        // Copied by another request meanwhile: that one stays, and the
        // media cleanup takes this one.
        await this.copies
          .createQueryBuilder()
          .insert()
          .values({ groupActorId: group.id, stickerId: sticker.id, mediaId })
          .orIgnore()
          .execute();
        mediaIds.set(sticker.id, mediaId);
      },
    );
    const images = await this.media.images([...mediaIds.values()]);
    return {
      limit: this.stickers.limit,
      packs: packs.map(({ id, name, stickers }) => ({
        id,
        name,
        owner: `@${group.username}@${group.domain}`,
        visibility: 'members' as const,
        canEdit: false,
        mine: false,
        inCollection: false,
        available: true,
        deleted: false,
        stickers: stickers.flatMap((sticker) => {
          const image = images.get(mediaIds.get(sticker.id) ?? '');
          return image
            ? [
                {
                  ...image,
                  id: sticker.id,
                  packId: null,
                  caption: sticker.alt,
                  altText: sticker.alt,
                },
              ]
            : [];
        }),
      })),
    };
  }

  /** The copy here of the group's sticker, when it has one. */
  async copyOf(
    groupActorId: string,
    stickerId: string,
  ): Promise<string | null> {
    const row = await this.copies.findOneBy({ groupActorId, stickerId });
    return row?.mediaId ?? null;
  }
}
