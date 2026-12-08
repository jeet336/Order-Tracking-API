import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createPool } from '../../src/db/pool.js';
import { createTestPool } from '../helpers/testDb.js';

describe('GET /health', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = createTestPool();
    app = buildApp({ pool });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('returns 200 when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'up' });
  });

  it('returns 503 in the standard error format when the database is unreachable', async () => {
    // Port 1 on localhost: nothing listens there, so the connection is refused immediately.
    const deadPool = createPool('postgres://nobody:nothing@127.0.0.1:1/unreachable_test');
    const deadApp = buildApp({ pool: deadPool });
    try {
      const res = await deadApp.inject({ method: 'GET', url: '/health' });

      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Database is unreachable' },
      });
    } finally {
      await deadApp.close();
      await deadPool.end();
    }
  });

  it('echoes a caller-supplied X-Request-Id, and generates one otherwise', async () => {
    const withId = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'support-ticket-123' },
    });
    expect(withId.headers['x-request-id']).toBe('support-ticket-123');

    const withoutId = await app.inject({ method: 'GET', url: '/health' });
    expect(withoutId.headers['x-request-id']).toEqual(expect.any(String));
  });
});

describe('unknown routes', () => {
  it('return 404 in the standard error format', async () => {
    const pool = createTestPool();
    const app = buildApp({ pool });
    try {
      const res = await app.inject({ method: 'GET', url: '/nope' });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: { code: 'NOT_FOUND', message: 'Route GET /nope not found' },
      });
    } finally {
      await app.close();
      await pool.end();
    }
  });
});
