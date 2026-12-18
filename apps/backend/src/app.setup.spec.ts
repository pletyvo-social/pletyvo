import { logLevelsFrom } from './app.setup.js';

describe('logLevelsFrom', () => {
  it('keeps LOG_LEVEL and every level above it', () => {
    expect(logLevelsFrom('log')).toEqual(['log', 'warn', 'error', 'fatal']);
    expect(logLevelsFrom('warn')).toEqual(['warn', 'error', 'fatal']);
    expect(logLevelsFrom('verbose')).toHaveLength(6);
    expect(logLevelsFrom('fatal')).toEqual(['fatal']);
  });
});
