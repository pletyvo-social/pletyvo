import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { MediaModule } from '../media/media.module.js';
import { Sticker, StickerPack, StickerCollection } from './sticker.entity.js';
import { StickersService } from './stickers.service.js';
import {
  StickerModerationController,
  StickersController,
} from './stickers.controller.js';
@Module({
  imports: [
    ActorsModule,
    MediaModule,
    TypeOrmModule.forFeature([Sticker, StickerPack, StickerCollection]),
  ],
  providers: [StickersService],
  controllers: [StickersController, StickerModerationController],
  exports: [StickersService],
})
export class StickersModule {}
