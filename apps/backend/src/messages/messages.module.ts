import { Module } from '@nestjs/common';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { E2eeModule } from '../e2ee/e2ee.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { BlocksController } from './blocks.controller.js';
import { CatchUp } from './catch-up.js';
import { ConversationsController } from './conversations.controller.js';
import { E2eeKeysController } from './e2ee-keys.controller.js';
import { FollowsModule } from '../follows/follows.module.js';
import { MessagePeople } from './message-people.js';
import { MessagesService } from './messages.service.js';

/**
 * The client API of encrypted messages (`/api/v1/conversations`, other
 * people's keys under `/api/v1/e2ee`, and `/api/v1/blocks`). What is stored and who may write to
 * whom is src/conversations; the keys are src/e2ee.
 */
@Module({
  imports: [
    E2eeModule,
    ConversationsModule,
    FederationModule,
    ProfilesModule,
    ActorsModule,
    ClockModule,
    InstanceModule,
    MediaModule,
    FollowsModule,
  ],
  controllers: [E2eeKeysController, ConversationsController, BlocksController],
  providers: [MessagePeople, CatchUp, MessagesService],
  exports: [MessagePeople],
})
export class MessagesModule {}
