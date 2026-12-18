import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { AppException } from '../common/app.exception.js';
import type { User } from '../users/user.entity.js';

/**
 * This server's administrators only, on every route of the moderation
 * controller (`/admin/*`). The role comes from the account authentication
 * loaded for this request, never from the token: a role taken back counts
 * from the next request. Runs after the global guards, so a guest gets
 * their 401 first.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user } = context
      .switchToHttp()
      .getRequest<{ user?: Pick<User, 'role'> }>();
    if (user?.role !== 'admin') {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'ADMIN_ONLY',
        'errors.moderation.adminOnly',
      );
    }
    return true;
  }
}
