import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { I18nModule } from '@nestjs/i18n';
import { ScheduleModule } from '@nestjs/schedule';
import { ActorsModule } from './actors/actors.module.js';
import { StickersModule } from './stickers/stickers.module.js';
import { AlbumsModule } from './albums/albums.module.js';
import { AuthModule } from './auth/auth.module.js';
import { authenticationOptions } from './auth/authentication.options.js';
import { AppMailModule } from './mail/mail.module.js';
import { ActivityLogModule } from './common/activity-log.js';
import { BackgroundJobsModule } from './common/background-jobs.js';
import { HttpErrorFilter } from './common/http-error.filter.js';
import { createValidationPipe } from './common/validation.pipe.js';
import type { Env } from './config/env.schema.js';
import { validateEnv } from './config/validate-env.js';
import { ConversationsModule } from './conversations/conversations.module.js';
import { DatabaseModule } from './database/database.module.js';
import { DatabaseOutboxModule } from './database/outbox.module.js';
import { E2eeModule } from './e2ee/e2ee.module.js';
import { FederationModule } from './federation/federation.module.js';
import { FriendsModule } from './friends/friends.module.js';
import { GroupMembersApiModule } from './groups/group-members-api.module.js';
import { GroupsModule } from './groups/groups.module.js';
import { PersonasModule } from './personas/personas.module.js';
import { HealthModule } from './health/health.module.js';
import { InstanceModule } from './instance/instance.module.js';
import { MediaModule } from './media/media.module.js';
import { GroupChatsModule } from './group-chats/group-chats.module.js';
import { MessagesModule } from './messages/messages.module.js';
import { FederationBlocksModule } from './federation-blocks/federation-blocks.module.js';
import { ModerationModule } from './moderation/moderation.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { i18nOptions } from './i18n/i18n.options.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { PostsModule } from './posts/posts.module.js';
import { PeopleApiModule } from './profiles/people-api.module.js';
import { ProfilesModule } from './profiles/profiles.module.js';
import { RemotePeopleModule } from './profiles/remote-people.module.js';
import { SearchModule } from './search/search.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    I18nModule.forRootAsync(i18nOptions),
    DatabaseModule,
    // What other servers are sent, recorded with the change that makes it.
    DatabaseOutboxModule,
    ScheduleModule.forRoot(),
    // Whether this instance does the background work (BACKGROUND_JOBS): off,
    // it stops the scheduled cleanups, and the outbox relay, federation's
    // queue and the push sender don't start.
    BackgroundJobsModule,
    EventEmitterModule.forRoot(),
    // Queues in Redis (Web Push), under REDIS_PREFIX like the rest.
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: { url: config.get('REDIS_URL', { infer: true }) },
        prefix: `${config.get('REDIS_PREFIX', { infer: true })}bull`,
      }),
    }),
    // Email over SMTP (SMTP_*): sign-up codes, sent by the background jobs.
    AppMailModule,
    ActivityLogModule,
    // Global guards run in import order: authentication sets the user,
    // authorization reads it, and the rate limiter counts per user.
    AuthenticationModule.forRootAsync(authenticationOptions),
    AuthorizationModule.forRoot(),
    RateLimitModule,
    HealthModule,
    InstanceModule,
    ActorsModule,
    MediaModule,
    UsersModule,
    AuthModule,
    ModerationModule,
    FederationBlocksModule,
    ProfilesModule,
    GroupsModule,
    GroupMembersApiModule,
    PersonasModule,
    FriendsModule,
    StickersModule,
    AlbumsModule,
    E2eeModule,
    ConversationsModule,
    MessagesModule,
    GroupChatsModule,
    PostsModule,
    NotificationsModule,
    FederationModule,
    SearchModule,
    PeopleApiModule,
    RemotePeopleModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: HttpErrorFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class AppModule {}
