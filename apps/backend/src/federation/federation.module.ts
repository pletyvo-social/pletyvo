import { Module } from '@nestjs/common';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
  FederationService,
} from './federation.service.js';

/**
 * ActivityPub with Fedify. Its middleware is mounted by configureApp(),
 * ahead of Nest's.
 */
@Module({
  providers: [
    {
      provide: FEDERATION_SETTINGS,
      useValue: { allowPrivateAddress: false } satisfies FederationSettings,
    },
    FederationService,
  ],
  exports: [FederationService],
})
export class FederationModule {}
