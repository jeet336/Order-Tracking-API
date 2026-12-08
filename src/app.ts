import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type pg from 'pg';
import { errorHandler, notFoundHandler } from './errors.js';
import { healthRoutes } from './routes/health.js';
import { orderRoutes } from './routes/orders.js';
import { warehouseRoutes } from './routes/warehouses.js';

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

  // Zod schemas validate requests AND responses (a response that doesn't match its
  // schema is a 500, so we can never leak a field we didn't mean to return).
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Echo the request id back, so a client reporting a problem can quote it and
  // support can find the exact log lines.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // JSON-only API: without this, Fastify would accept text/plain bodies as strings and
  // the client would get a confusing validation error instead of 415.
  app.removeContentTypeParser('text/plain');

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  // OpenAPI spec generated from the same Zod schemas: docs can't drift from behavior.
  void app.register(fastifySwagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'Order Tracking API',
        version: '0.1.0',
        description:
          'Orders for a fulfillment company: create (idempotent), route to a warehouse, ' +
          'move through a status state machine with an audit trail, and list with cursor pagination.',
      },
      tags: [
        { name: 'orders', description: 'Create, read, list and transition orders' },
        { name: 'warehouses', description: 'Fulfillment centers' },
        { name: 'health', description: 'Readiness' },
      ],
    },
    transform: jsonSchemaTransform,
    // Publishes schemas named with .meta({ id }) under components.schemas, so the
    // $refs pointing at them resolve. Without it the spec had broken references.
    transformObject: jsonSchemaTransformObject,
  });
  void app.register(fastifySwaggerUi, { routePrefix: '/docs' });

  void app.register(healthRoutes, { pool });
  void app.register(warehouseRoutes, { pool });
  void app.register(orderRoutes, { pool });

  return app;
}
