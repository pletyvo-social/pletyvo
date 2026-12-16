import { Module } from '@nestjs/common';
import { ActorsModule } from '../actors/actors.module.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { E2eeModule } from '../e2ee/e2ee.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { ConversationsController } from './conversations.controller.js';
import { E2eeKeysController } from './e2ee-keys.controller.js';
import { MessagePeople } from './message-people.js';
import { MessagesService } from './messages.service.js';

/**
 * The client API of encrypted messages (`/api/v1/conversations`, and other
 * people's keys under `/api/v1/e2ee`). What is stored and who may write to
 * whom is src/conversations; the keys are src/e2ee.
 */
@Module({
  imports: [
    E2eeModule,
    ConversationsModule,
    FederationModule,
    ProfilesModule,
    ActorsModule,
    InstanceModule,
  ],
  controllers: [E2eeKeysController, ConversationsController],
  providers: [MessagePeople, MessagesService],
})
export class MessagesModule {}
