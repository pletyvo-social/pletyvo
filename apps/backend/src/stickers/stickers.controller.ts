import {
  Controller,
  Body,
  Get,
  Post,
  Delete,
  Patch,
  Put,
  Query,
  Param,
  UseGuards,
  Redirect,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { User } from '../users/user.entity.js';
import { AdminGuard } from '../moderation/admin.guard.js';
import { ApiRoute } from '../openapi/api-route.js';
import { StickersService } from './stickers.service.js';
import { packSchema, packsSchema } from './sticker.views.js';
import {
  idSchema,
  packInput,
  type PackInput,
  listSchema,
  sizeSchema,
  orderSchema,
  reasonSchema,
} from './sticker.schemas.js';
import { groupParamSchema } from '../groups/group.schemas.js';
import { usernameParamSchema } from '../profiles/profile.schemas.js';
const missingErrors = {
  404: { STICKER_NOT_FOUND: 'Unknown pack or sticker.' },
};
const accessErrors = {
  ...missingErrors,
  403: { FORBIDDEN: 'No access to this pack.' },
};
const orderErrors = {
  400: { INVALID_PACK: 'Invalid pack contents or collection order.' },
};
const saveErrors = {
  ...accessErrors,
  400: {
    ...orderErrors[400],
    INVALID_MEDIA: 'Upload unavailable or not a sticker.',
    PACK_FULL: 'Too many stickers.',
  },
};
const moderationErrors = {
  ...missingErrors,
  403: { ADMIN_ONLY: 'Server administrators only.' },
};
@Controller()
export class StickersController {
  constructor(private readonly stickers: StickersService) {}
  @ApiRoute({
    summary: 'Sticker image, including previously sent stickers',
    access: 'public',
    errors: missingErrors,
    response: {
      status: 302,
      description: 'Stored WebP',
      headers: { Location: { description: 'Image URL' } },
    },
  })
  @Get('stickers/:id/image')
  @Redirect()
  async image(
    @Param('id', { schema: idSchema }) id: string,
    @Query({ schema: sizeSchema }) query: { size?: string },
  ) {
    const image = await this.stickers.image(id);
    return { url: query.size === 'small' ? image.smallUrl : image.url };
  }
  @ApiRoute({
    summary: 'Sticker packs: mine',
    response: { description: 'packs', schema: packsSchema },
  })
  @Can.Anyone()
  @Get('sticker-packs/mine')
  async mine(@CurrentUser() user: User) {
    return this.stickers.list(user, 'mine');
  }
  @ApiRoute({
    summary: 'Sticker packs: picker',
    response: { description: 'packs', schema: packsSchema },
  })
  @Can.Anyone()
  @Get('stickers/picker')
  async picker(
    @CurrentUser() user: User,
    @Query({ schema: listSchema }) query: { group?: string },
  ) {
    return this.stickers.list(user, 'picker', query.group);
  }
  @ApiRoute({
    summary: 'Sticker packs: profile',
    access: 'optional',
    response: { description: 'packs', schema: packsSchema },
  })
  @Can.Anyone()
  @Get('profiles/:username/sticker-packs')
  async profile(
    @CurrentUser() user: User | undefined,
    @Param('username', { schema: usernameParamSchema }) username: string,
  ) {
    return this.stickers.list(user, 'profile', username);
  }
  @ApiRoute({
    summary: 'Sticker packs: group',
    response: { description: 'packs', schema: packsSchema },
  })
  @Can.Anyone()
  @Get('groups/:slug/sticker-packs')
  async group(
    @CurrentUser() user: User,
    @Param('slug', { schema: groupParamSchema }) slug: string,
  ) {
    return this.stickers.list(user, 'group', slug);
  }
  @ApiRoute({
    errors: missingErrors,
    summary: 'Sticker packs: pack',
    access: 'optional',
    response: { description: 'pack', schema: packSchema },
  })
  @Can.Anyone()
  @Get('sticker-packs/:id')
  async pack(
    @CurrentUser() user: User | undefined,
    @Param('id', { schema: idSchema }) id: string,
  ) {
    return this.stickers.one(user, id);
  }
  @ApiRoute({
    errors: missingErrors,
    summary: 'Open the pack of a sent sticker',
    access: 'optional',
    response: { description: 'pack', schema: packSchema },
  })
  @Can.Anyone()
  @Get('stickers/:id')
  async fromSticker(
    @CurrentUser() user: User | undefined,
    @Param('id', { schema: idSchema }) id: string,
  ) {
    return this.stickers.one(user, (await this.stickers.image(id)).packId);
  }
  @ApiRoute({
    errors: saveErrors,
    summary: 'Create a personal sticker pack',
    response: { status: 201, description: 'pack', schema: packSchema },
  })
  @Can.Anyone()
  @Post('sticker-packs')
  async create(
    @CurrentUser() user: User,
    @Body({ schema: packInput.required({ visibility: true }) })
    input: PackInput,
  ) {
    return this.stickers.save(user, input);
  }
  @ApiRoute({
    errors: saveErrors,
    summary: 'Create a members-only group sticker pack',
    response: { status: 201, description: 'pack', schema: packSchema },
  })
  @Can.Anyone()
  @Post('groups/:slug/sticker-packs')
  async createGroup(
    @CurrentUser() user: User,
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: packInput.omit({ visibility: true }) }) input: PackInput,
  ) {
    return this.stickers.save(user, input, undefined, slug);
  }
  @ApiRoute({
    errors: saveErrors,
    summary: 'Edit a pack and replace its ordered sticker list',
    response: { description: 'pack', schema: packSchema },
  })
  @Can.Anyone()
  @Patch('sticker-packs/:id')
  async replace(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: packInput }) input: PackInput,
  ) {
    return this.stickers.save(user, input, id);
  }
  @ApiRoute({
    errors: accessErrors,
    summary: 'Sticker packs: remove',
    response: { description: 'Done', status: 204 },
  })
  @Can.Anyone()
  @Delete('sticker-packs/:id')
  async remove(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: string,
  ) {
    return this.stickers.remove(user, id);
  }
  @ApiRoute({
    errors: accessErrors,
    summary: 'Sticker packs: collect',
    response: { description: 'Done', status: 204 },
  })
  @Can.Anyone()
  @Put('sticker-packs/:id/collection')
  async collect(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: string,
  ) {
    return this.stickers.collection(user, id, true);
  }
  @ApiRoute({
    errors: accessErrors,
    summary: 'Sticker packs: uncollect',
    response: { description: 'Done', status: 204 },
  })
  @Can.Anyone()
  @Delete('sticker-packs/:id/collection')
  async uncollect(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: string,
  ) {
    return this.stickers.collection(user, id, false);
  }
  @ApiRoute({
    errors: orderErrors,
    summary: 'Sticker packs: order',
    response: { description: 'Done', status: 204 },
  })
  @Can.Anyone()
  @Put('sticker-packs/collection/order')
  async order(
    @CurrentUser() user: User,
    @Body({ schema: orderSchema }) input: { packIds: string[] },
  ) {
    return this.stickers.reorder(user, input.packIds);
  }
}
@Controller('admin')
@UseGuards(AdminGuard)
export class StickerModerationController {
  constructor(private readonly stickers: StickersService) {}
  @ApiRoute({
    errors: moderationErrors,
    summary: 'Permanently remove a pack and its files as a server admin',
    response: { description: 'Done', status: 204 },
  })
  @Can.Anyone()
  @Delete('sticker-packs/:id')
  async takeDownPack(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: reasonSchema }) input: { reason?: string | null },
  ) {
    return this.stickers.takedown(user, id, false, input?.reason);
  }
  @ApiRoute({
    errors: moderationErrors,
    summary: 'Permanently remove one sticker as a server admin',
    response: { description: 'Done', status: 204 },
  })
  @Can.Anyone()
  @Delete('stickers/:id')
  async takeDownSticker(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: reasonSchema }) input: { reason?: string | null },
  ) {
    return this.stickers.takedown(user, id, true, input?.reason);
  }
}
