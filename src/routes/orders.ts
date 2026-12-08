import type { preValidationHookHandler } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { AppError } from '../errors.js';
import { ErrorResponseSchema } from '../schemas/common.js';
import {
  CreateOrderBodySchema,
  IdempotencyHeadersSchema,
  ListOrdersQuerySchema,
  OrderDetailSchema,
  OrderIdParamsSchema,
  OrderListSchema,
  TransitionBodySchema,
} from '../schemas/orders.js';
import * as service from '../services/orders.service.js';

export interface OrderRoutesOptions {
  pool: pg.Pool;
}

/**
 * Runs before body validation, so a request without the header always gets this
 * specific error, even if its body is also invalid.
 */
const requireIdempotencyKey: preValidationHookHandler = (request, _reply, done) => {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || key.trim() === '') {
    done(
      new AppError(
        400,
        'MISSING_IDEMPOTENCY_KEY',
        'The Idempotency-Key header is required for POST /orders (e.g. a UUID; reuse it when retrying).',
      ),
    );
    return;
  }
  done();
};

export const orderRoutes: FastifyPluginCallbackZod<OrderRoutesOptions> = (app, { pool }, done) => {
  app.post(
    '/orders',
    {
      preValidation: requireIdempotencyKey,
      schema: {
        tags: ['orders'],
        summary: 'Create an order',
        description:
          'Creates an order with its items, routes it to a warehouse by ship-to state, and records the initial "created" event. ' +
          'Requires an Idempotency-Key: repeating a request with the same key and body returns the original response ' +
          '(with header Idempotent-Replayed: true) instead of creating a second order; the same key with a different body is a 422.',
        headers: IdempotencyHeadersSchema,
        body: CreateOrderBodySchema,
        response: {
          201: OrderDetailSchema,
          400: ErrorResponseSchema,
          409: ErrorResponseSchema,
          422: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await service.createOrder(
        pool,
        request.headers['idempotency-key'],
        request.body,
      );
      request.log.info(
        {
          orderId: result.body.id,
          externalOrderId: result.body.externalOrderId,
          warehouse: result.body.warehouse.code,
          replayed: result.replayed,
        },
        result.replayed ? 'Order create replayed (idempotency key)' : 'Order created',
      );
      if (result.replayed) void reply.header('idempotent-replayed', 'true');
      return reply.status(result.status as 201).send(result.body);
    },
  );

  app.get(
    '/orders',
    {
      schema: {
        tags: ['orders'],
        summary: 'List orders',
        description:
          'Newest first. Filter by status and/or warehouse code. Cursor pagination: pass the previous ' +
          "response's nextCursor as cursor; nextCursor is null on the last page.",
        querystring: ListOrdersQuerySchema,
        response: { 200: OrderListSchema, 400: ErrorResponseSchema },
      },
    },
    async (request) => service.listOrders(pool, request.query),
  );

  app.get(
    '/orders/:id',
    {
      schema: {
        tags: ['orders'],
        summary: 'Get an order with its items and event history',
        params: OrderIdParamsSchema,
        response: { 200: OrderDetailSchema, 400: ErrorResponseSchema, 404: ErrorResponseSchema },
      },
    },
    async (request) => service.getOrder(pool, request.params.id),
  );

  app.post(
    '/orders/:id/transitions',
    {
      schema: {
        tags: ['orders'],
        summary: "Change an order's status",
        description:
          'Allowed: created → allocated → picked → packed → shipped → delivered; cancelled from created, allocated or picked. ' +
          'Any other transition is a 409 and changes nothing. Each successful transition adds an event in the same transaction.',
        params: OrderIdParamsSchema,
        body: TransitionBodySchema,
        response: {
          200: OrderDetailSchema,
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const { order, from } = await service.transitionOrder(
        pool,
        request.params.id,
        request.body.to,
        request.body.note,
      );
      request.log.info({ orderId: order.id, from, to: order.status }, 'Order status changed');
      return order;
    },
  );

  done();
};
