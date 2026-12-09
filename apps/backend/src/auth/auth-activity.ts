import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  type AuthenticationEvent,
  AuthenticationEvents,
} from '@nestjs/authentication';
import type { Subscription } from 'rxjs';
import { ActivityLog } from '../common/activity-log.js';

/**
 * Logs what TokenService reports (sign-ins, sign-outs, a reused refresh
 * token) as activity: ids only, never the events' metadata.
 */
@Injectable()
export class AuthActivity implements OnModuleInit, OnModuleDestroy {
  private subscription?: Subscription;

  constructor(
    private readonly events: AuthenticationEvents,
    private readonly activity: ActivityLog,
  ) {}

  onModuleInit(): void {
    this.subscription = this.events.events$.subscribe((event) =>
      this.record(event),
    );
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }

  private record(event: AuthenticationEvent): void {
    switch (event.type) {
      case 'sign-in':
        this.activity.record('user.signed_in', {
          userId: event.userId,
          sessionId: event.tokenFamilyId,
        });
        break;
      case 'sign-out':
        // Signing out everywhere is logged by AuthService: revokeAll() reports nothing.
        if (event.everywhere) break;
        this.activity.record('user.signed_out', {
          userId: event.userId,
          sessionId: event.tokenFamilyId,
        });
        break;
      case 'refresh-token-reused':
        this.activity.record('session.reuse_detected', {
          userId: event.userId,
          sessionId: event.tokenFamilyId,
        });
        break;
    }
  }
}
