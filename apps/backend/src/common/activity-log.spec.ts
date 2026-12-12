import { Logger } from '@nestjs/common';
import { ActivityLog, type ActivityIds } from './activity-log.js';

describe('ActivityLog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs the event with its ids', () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    new ActivityLog().record('user.registered', {
      userId: 'u1',
      actorId: 'a1',
    });
    expect(log).toHaveBeenCalledWith({
      event: 'user.registered',
      userId: 'u1',
      actorId: 'a1',
    });
  });

  it('keeps a comment id', () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    new ActivityLog().record('comment.created', {
      userId: 'u1',
      postId: 'p1',
      commentId: 'c1',
    });
    expect(log).toHaveBeenCalledWith({
      event: 'comment.created',
      userId: 'u1',
      postId: 'p1',
      commentId: 'c1',
    });
  });

  it('drops anything that is not an id, even when the types are bypassed', () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const user = {
      userId: 'u1',
      email: 'olena@example.com',
      username: 'olena',
    };
    new ActivityLog().record('user.signed_in', user as ActivityIds);
    expect(log).toHaveBeenCalledWith({ event: 'user.signed_in', userId: 'u1' });
  });

  it('logs a detected token reuse as a warning', () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    new ActivityLog().record('session.reuse_detected', {
      userId: 'u1',
      sessionId: 'f1',
    });
    expect(warn).toHaveBeenCalledWith({
      event: 'session.reuse_detected',
      userId: 'u1',
      sessionId: 'f1',
    });
  });
});
