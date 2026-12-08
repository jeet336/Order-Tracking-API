import type { FastifyPluginCallback } from 'fastify';
import type pg from 'pg';
import { AppError } from '../errors.js';

export interface HealthRoutesOptions {
  pool: pg.Pool;
}

/**
 * GET /health: reports whether the API can actually reach its database.
 * Load balancers and orchestrators use this to decide whether to send traffic here.
 */
export const healthRoutes: FastifyPluginCallback<HealthRoutesOptions> = (app, { pool }, done) => {
  app.get('/health', async (request) => {
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      request.log.warn({ err }, 'Health check failed: database unreachable');
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Database is unreachable');
    }
    return { status: 'ok', db: 'up' } as const;
  });
  done(); // this plugin only registers routes, so it is finished immediately
};
