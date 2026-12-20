import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediaModule } from '../media/media.module.js';
import { Sticker, StickerPack, StickerCollection } from './sticker.entity.js';
import { StickersService } from './stickers.service.js';
import {
  StickerModerationController,
  StickersController,
} from './stickers.controller.js';
@Module({
  imports: [
    MediaModule,
    TypeOrmModule.forFeature([Sticker, StickerPack, StickerCollection]),
  ],
  providers: [StickersService],
  controllers: [StickersController, StickerModerationController],
  exports: [StickersService],
})
export class StickersModule {}
