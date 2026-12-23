import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { RemotePeopleModule } from '../profiles/remote-people.module.js';
import { AlbumPhoto } from './album-photo.entity.js';
import {
  AlbumsController,
  ProfilePhotosController,
} from './albums.controller.js';
import { AlbumsService } from './albums.service.js';
import { PhotoAlbum } from './photo-album.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([PhotoAlbum, AlbumPhoto]),
    ActorsModule,
    ClockModule,
    InstanceModule,
    MediaModule,
    ProfilesModule,
    RemotePeopleModule,
  ],
  controllers: [ProfilePhotosController, AlbumsController],
  providers: [AlbumsService],
  exports: [AlbumsService],
})
export class AlbumsModule {}
