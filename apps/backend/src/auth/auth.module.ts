import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClockModule } from '../common/clock.js';
import { ActorsModule } from '../actors/actors.module.js';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { UsersModule } from '../users/users.module.js';
import { AllowedOriginGuard } from './allowed-origin.guard.js';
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

@Module({
  imports: [
    TypeOrmModule.forFeature([RefreshToken, RefreshTokenFamilyRevocation]),
    UsersModule,
    ActorsModule,
    ProfilesModule,
    ClockModule,
    CaptchaModule,
    InstanceModule,
  ],
  controllers: [AuthController],
  providers: [
    JwtAuthProvider,
    PostgresRefreshTokenStore,
    RefreshTokenCleanup,
    AuthService,
    AuthActivity,
    RefreshCookie,
    AllowedOriginGuard,
    RegistrationOpenGuard,
  ],
  exports: [PostgresRefreshTokenStore, RefreshCookie, AllowedOriginGuard],
})
export class AuthModule {}
