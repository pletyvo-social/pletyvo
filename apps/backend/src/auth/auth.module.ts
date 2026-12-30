import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BackgroundJobsModule } from '../common/background-jobs.js';
import { ClockModule } from '../common/clock.js';
import { RedisModule } from '../common/redis.js';
import { ActorsModule } from '../actors/actors.module.js';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { UsersModule } from '../users/users.module.js';
import { AllowedOriginGuard } from './allowed-origin.guard.js';
import { AppAuthController } from './app-auth.controller.js';
import { AppRequestGuard } from './app-request.guard.js';
import { AppSignIns } from './app-sign-ins.js';
import { RegistrationOpenGuard } from './registration-open.guard.js';
import { AuthActivity } from './auth-activity.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { RefreshCookie } from './refresh-cookie.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import { RefreshTokenCleanup } from './refresh-token.cleanup.js';
import {
  RefreshToken,
  RefreshTokenFamilyRevocation,
} from './refresh-token.entity.js';
import { PostgresRefreshTokenStore } from './refresh-token.store.js';
import { EmailSendLimit } from './email-send-limit.js';
import { PendingSignups } from './pending-signups.js';
import { SignupCodes } from './signup-code.js';
import {
  SIGNUP_MAIL_JOB_OPTIONS,
  SIGNUP_MAIL_QUEUE,
  SignupCodeJobs,
} from './signup-code.jobs.js';
import { SignupCodeProcessor } from './signup-code.processor.js';
import { SIGNUP_SETTINGS, signupSettingsFrom } from './signup-settings.js';
import { SignupService } from './signup.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([RefreshToken, RefreshTokenFamilyRevocation]),
    UsersModule,
    ActorsModule,
    ProfilesModule,
    ClockModule,
    CaptchaModule,
    InstanceModule,
    // Sign-ups waiting for their emailed code, and the queue that sends it.
    RedisModule,
    BackgroundJobsModule,
    BullModule.registerQueue({
      name: SIGNUP_MAIL_QUEUE,
      defaultJobOptions: SIGNUP_MAIL_JOB_OPTIONS,
    }),
  ],
  controllers: [AuthController, AppAuthController],
  providers: [
    JwtAuthProvider,
    PostgresRefreshTokenStore,
    RefreshTokenCleanup,
    AppSignIns,
    AuthService,
    AuthActivity,
    RefreshCookie,
    AllowedOriginGuard,
    AppRequestGuard,
    RegistrationOpenGuard,
    {
      provide: SIGNUP_SETTINGS,
      inject: [ConfigService],
      useFactory: signupSettingsFrom,
    },
    PendingSignups,
    SignupCodes,
    EmailSendLimit,
    SignupCodeJobs,
    SignupCodeProcessor,
    SignupService,
  ],
  exports: [
    PostgresRefreshTokenStore,
    RefreshCookie,
    AllowedOriginGuard,
    AppRequestGuard,
  ],
})
export class AuthModule {}
