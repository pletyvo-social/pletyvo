import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RedisModule } from '../common/redis.js';
import { InstanceModule } from '../instance/instance.module.js';
import { BlockedDomain } from './blocked-domain.entity.js';
import { FederationBlocks } from './federation-blocks.service.js';

/**
 * Servers blocked by domain: the rules administrators set, and the check
 * federation makes of every server it hears from or reaches
 * (`/admin/federation/blocks`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([BlockedDomain]),
    RedisModule,
    InstanceModule,
  ],
  providers: [FederationBlocks],
  exports: [FederationBlocks],
})
export class FederationBlocksModule {}
