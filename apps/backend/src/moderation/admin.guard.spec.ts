import { HttpStatus, type ExecutionContext } from '@nestjs/common';
import { AppException } from '../common/app.exception.js';
import { AdminGuard } from './admin.guard.js';

describe('AdminGuard', () => {
  const guard = new AdminGuard();
  const contextWith = (user: unknown) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;

  it("lets this server's administrators through", () => {
    expect(guard.canActivate(contextWith({ role: 'admin' }))).toBe(true);
  });

  it.each([
    ['someone else', { role: 'user' }],
    ['nobody', undefined],
  ])('answers 403 ADMIN_ONLY to %s', (_, user) => {
    let thrown: unknown;
    try {
      guard.canActivate(contextWith(user));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppException);
    expect((thrown as AppException).errorCode).toBe('ADMIN_ONLY');
    expect((thrown as AppException).getStatus()).toBe(HttpStatus.FORBIDDEN);
  });
});
