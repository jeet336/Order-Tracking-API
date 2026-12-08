import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type pg from 'pg';
import { errorHandler, notFoundHandler } from './errors.js';
import { healthRoutes } from './routes/health.js';

export interface BuildAppOptions {
  pool: pg.Pool;
  logger?: FastifyServerOptions['logger'];
}

/**
 * Builds the app without starting a network listener. The real server and the tests
 * both call this, so tests exercise exactly the same routes, hooks and error handling.
 * The database pool is passed in, so tests can hand in a pool for the test database.
 */
export function buildApp({ pool, logger = false }: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger,
    // Reuse a caller's X-Request-Id if they send one, so a request can be traced
    // across services; otherwise Fastify generates one.
    requestIdHeader: 'x-request-id',
  });

  // Echo the request id back, so a client reporting a problem can quote it and
  // support can find the exact log lines.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  void app.register(healthRoutes, { pool });

  return app;
}
