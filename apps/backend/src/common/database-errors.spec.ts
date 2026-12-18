import { QueryFailedError } from 'typeorm';
import { isUniqueViolation } from './database-errors.js';

function queryFailed(driverError: object): QueryFailedError {
  return new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('failed'), driverError),
  );
}

describe('isUniqueViolation', () => {
  it('matches any unique violation when no constraint is named', () => {
    expect(
      isUniqueViolation(
        queryFailed({ code: '23505', constraint: 'users_email_key' }),
      ),
    ).toBe(true);
    expect(isUniqueViolation(queryFailed({ code: '23505' }))).toBe(true);
  });

  it('matches only the named constraints', () => {
    const error = queryFailed({
      code: '23505',
      constraint: 'actors_uri_key',
    });
    expect(
      isUniqueViolation(error, 'actors_username_domain_key', 'actors_uri_key'),
    ).toBe(true);
    expect(isUniqueViolation(error, 'users_email_key')).toBe(false);
  });

  it('does not match a named constraint when the driver reports none', () => {
    expect(
      isUniqueViolation(queryFailed({ code: '23505' }), 'users_email_key'),
    ).toBe(false);
  });

  it('ignores other database errors', () => {
    // 23503: foreign_key_violation, which also carries a constraint.
    expect(
      isUniqueViolation(
        queryFailed({ code: '23503', constraint: 'users_email_key' }),
        'users_email_key',
      ),
    ).toBe(false);
  });

  it('ignores errors that are not failed queries', () => {
    expect(
      isUniqueViolation(
        Object.assign(new Error('failed'), {
          code: '23505',
          constraint: 'users_email_key',
        }),
      ),
    ).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
  });
});
