import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PUSH_SETTINGS,
  type PushSettings,
  VAPID_KEYS,
  vapidKeysFrom,
  WebPushService,
} from './web-push.service.js';

/** Web Push itself: the VAPID keys and sending. Instance reads its public key. */
@Module({
  providers: [
    { provide: VAPID_KEYS, inject: [ConfigService], useFactory: vapidKeysFrom },
    {
      provide: PUSH_SETTINGS,
      useValue: { anyEndpoint: false } satisfies PushSettings,
    },
    WebPushService,
  ],
  exports: [WebPushService],
})
export class WebPushModule {}
