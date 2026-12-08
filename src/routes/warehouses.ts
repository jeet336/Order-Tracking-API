import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { listWarehouses } from '../repositories/warehouses.repo.js';
import { WarehouseListSchema } from '../schemas/warehouses.js';

export const warehouseRoutes: FastifyPluginCallbackZod<{ pool: pg.Pool }> = (
  app,
  { pool },
  done,
) => {
  app.get(
    '/warehouses',
    {
      schema: {
        tags: ['warehouses'],
        summary: 'List warehouses',
        response: { 200: WarehouseListSchema },
      },
    },
    async () => {
      const rows = await listWarehouses(pool);
      return { data: rows.map(({ code, name, state }) => ({ code, name, state })) };
    },
  );
  done();
};
