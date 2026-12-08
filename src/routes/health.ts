import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { ErrorResponseSchema } from '../schemas/common.js';

export interface HealthRoutesOptions {
  pool: pg.Pool;
}

/**
 * GET /health: reports whether the API can actually reach its database
 * (a readiness check: see LEARNING_NOTES.md, Phase 1 review).
 */
export const healthRoutes: FastifyPluginCallbackZod<HealthRoutesOptions> = (
  app,
  { pool },
  done,
) => {
  app.get(
    '/health',
    {
      schema: {
        tags: ['health'],
        summary: 'Readiness check (includes the database)',
        response: {
          200: z.object({ status: z.literal('ok'), db: z.literal('up') }),
          503: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      try {
        await pool.query('SELECT 1');
      } catch (err) {
        request.log.warn({ err }, 'Health check failed: database unreachable');
        throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Database is unreachable');
      }
      return { status: 'ok', db: 'up' } as const;
    },
  );
  done(); // this plugin only registers routes, so it is finished immediately
};
