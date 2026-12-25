import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StorageModule } from '@nestjs/storage';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClockModule } from '../common/clock.js';
import { derivedKey } from '../common/derived-key.js';
import type { Env } from '../config/env.schema.js';
import { InstanceModule } from '../instance/instance.module.js';
import { PendingMediaDeletion } from './pending-media-deletion.entity.js';
import { MediaCleanup } from './media.cleanup.js';
import { MediaController, MediaFilesController } from './media.controller.js';
import { Media } from './media.entity.js';
import { MediaService } from './media.service.js';
import { createMediaDisk, MEDIA_DISK, MediaStorage } from './media-storage.js';
import { OpaqueFiles } from './opaque-files.js';
import { UploadsController } from './uploads.controller.js';
import { UPLOAD_FILE_PATH, UploadsService } from './uploads.service.js';
import { VideoProcessor } from './video-processor.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Media, PendingMediaDeletion]),
    StorageModule.forRootAsync({
      isGlobal: false,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        default: MEDIA_DISK,
        disks: {
          [MEDIA_DISK]: createMediaDisk(
            {
              MEDIA_STORAGE: config.get('MEDIA_STORAGE', { infer: true }),
              MEDIA_DIR: config.get('MEDIA_DIR', { infer: true }),
              S3_ENDPOINT: config.get('S3_ENDPOINT', { infer: true }),
              S3_REGION: config.get('S3_REGION', { infer: true }),
              S3_BUCKET: config.get('S3_BUCKET', { infer: true }),
              S3_ACCESS_KEY_ID: config.get('S3_ACCESS_KEY_ID', { infer: true }),
              S3_SECRET_ACCESS_KEY: config.get('S3_SECRET_ACCESS_KEY', {
                infer: true,
              }),
              S3_FORCE_PATH_STYLE: config.get('S3_FORCE_PATH_STYLE', {
                infer: true,
              }),
              S3_PREFIX: config.get('S3_PREFIX', { infer: true }),
            },
            {
              baseUrl: `${config.get('INSTANCE_URL', { infer: true })}/api/v1${UPLOAD_FILE_PATH}`,
              keys: [derivedKey(config, 'pletyvo upload links')],
            },
          ),
        },
      }),
    }),
    InstanceModule,
    ClockModule,
  ],
  controllers: [MediaController, MediaFilesController, UploadsController],
  providers: [
    MediaService,
    MediaStorage,
    OpaqueFiles,
    MediaCleanup,
    UploadsService,
    VideoProcessor,
  ],
  exports: [
    MediaCleanup,
    MediaStorage,
    MediaService,
    OpaqueFiles,
    UploadsService,
    VideoProcessor,
  ],
})
export class MediaModule {}
