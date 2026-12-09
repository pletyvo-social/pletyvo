import { Module } from '@nestjs/common';
import { InstanceUrls } from './instance-urls.js';

@Module({ providers: [InstanceUrls], exports: [InstanceUrls] })
export class InstanceModule {}
