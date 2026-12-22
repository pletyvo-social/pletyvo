import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RedisModule } from '../common/redis.js';
import { InstanceModule } from '../instance/instance.module.js';
import { AdminGuard } from '../moderation/admin.guard.js';
import { BlockedDomain } from './blocked-domain.entity.js';
import { FederationBlocksController } from './federation-blocks.controller.js';
import { FederationBlocks } from './federation-blocks.service.js';
import { OutboundGuard } from './outbound-guard.provider.js';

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
  controllers: [FederationBlocksController],
  providers: [AdminGuard, FederationBlocks, OutboundGuard],
  exports: [FederationBlocks],
})
export class FederationBlocksModule {}
