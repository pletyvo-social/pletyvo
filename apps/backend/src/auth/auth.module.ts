import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClockModule } from '../common/clock.js';
import { UsersModule } from '../users/users.module.js';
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
    ClockModule,
  ],
  providers: [JwtAuthProvider, PostgresRefreshTokenStore, RefreshTokenCleanup],
  exports: [PostgresRefreshTokenStore],
})
export class AuthModule {}
