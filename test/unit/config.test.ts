import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const validUrl = 'postgres://u:p@localhost:5432/order_tracking';

describe('loadConfig', () => {
  it('applies defaults and converts PORT from a string to a number', () => {
    const config = loadConfig({ DATABASE_URL: validUrl, PORT: '8080' });

    expect(config).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 8080,
      LOG_LEVEL: 'info',
      DATABASE_URL: validUrl,
    });
  });

  it('fails fast with a readable message when DATABASE_URL is missing', () => {
    expect(() => loadConfig({})).toThrow(/Invalid environment configuration[\s\S]*DATABASE_URL/);
  });

  it('rejects a DATABASE_URL that is not a postgres URL', () => {
    expect(() => loadConfig({ DATABASE_URL: 'http://localhost/db' })).toThrow(/postgres:\/\//);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => loadConfig({ DATABASE_URL: validUrl, PORT: '70000' })).toThrow(/PORT/);
  });
});
