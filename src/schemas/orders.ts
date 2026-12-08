import { z } from 'zod';
import { ORDER_STATUSES } from '../domain/orderStatus.js';
import { isUsStateCode } from '../domain/usStates.js';

/**
 * Request and response shapes for /orders. One Zod schema per shape gives us:
 * runtime validation, TypeScript types (z.infer) and the OpenAPI docs at /docs.
 *
 * Request objects are STRICT: an unknown field (e.g. a typo like "shipToSate")
 * is a 400, not silently ignored.
 */

/**
 * Error messages that say what's wrong in plain words: "shipToState is required"
 * instead of Zod's default "Invalid input: expected string, received undefined".
 */
function messages(field: string, expected: string) {
  return {
    error: (issue: { input?: unknown }) =>
      issue.input === undefined ? `${field} is required` : `${field} must be ${expected}`,
  };
}

function statusSchema(field: string) {
  return z.enum(ORDER_STATUSES, messages(field, `one of: ${ORDER_STATUSES.join(', ')}`));
}
export const OrderStatusSchema = statusSchema('status');

// ---------- requests ----------

const SkuSchema = z
  .string(messages('sku', 'a string'))
  .trim()
  .toUpperCase() // stored uppercase, so "tee-blk-m" and "TEE-BLK-M" are the same SKU
  .regex(
    /^[A-Z0-9][A-Z0-9._-]{0,63}$/,
    'SKU must be 1-64 characters (letters, digits, ".", "_", "-"), starting with a letter or digit',
  )
  .meta({ example: 'TEE-BLK-M' });

const OrderItemInputSchema = z.strictObject({
  sku: SkuSchema,
  quantity: z
    .int(messages('quantity', 'a whole number'))
    .min(1, 'quantity must be at least 1')
    .max(10_000, 'quantity must be at most 10000 per line'),
});

export const CreateOrderBodySchema = z
  .strictObject(
    {
      externalOrderId: z
        .string(messages('externalOrderId', 'a string'))
        .trim()
        .min(1, 'externalOrderId is required')
        .max(100)
        .meta({ example: 'WEB-100300' }),
      customerName: z
        .string(messages('customerName', 'a string'))
        .trim()
        .min(1, 'customerName is required')
        .max(200)
        .meta({ example: 'Jordan Lee' }),
      shipToState: z
        .string(messages('shipToState', 'a string'))
        .trim()
        .toUpperCase()
        .refine(isUsStateCode, 'shipToState must be a US state code such as "TX" (50 states + DC)')
        .meta({ example: 'TX', description: 'Two-letter US state code; case-insensitive' }),
      items: z
        .array(OrderItemInputSchema, messages('items', 'an array'))
        .min(1, 'an order needs at least one item')
        .max(100, 'an order can have at most 100 lines'),
    },
    messages('request body', 'a JSON object'),
  )
  .superRefine((order, ctx) => {
    // Compared AFTER normalization, so "tee-blk-m" duplicates "TEE-BLK-M".
    const firstSeenAt = new Map<string, number>();
    order.items.forEach((item, index) => {
      const first = firstSeenAt.get(item.sku);
      if (first === undefined) {
        firstSeenAt.set(item.sku, index);
        return;
      }
      ctx.addIssue({
        code: 'custom',
        path: ['items', index, 'sku'],
        message: `Duplicate SKU '${item.sku}' (also in items[${first}]): combine them into one line with the total quantity`,
      });
    });
  });
export type CreateOrderInput = z.infer<typeof CreateOrderBodySchema>;

export const IdempotencyHeadersSchema = z.looseObject({
  // looseObject: headers we don't list (content-type etc.) must be kept, not stripped.
  'idempotency-key': z
    .string()
    .min(1)
    .max(255, 'Idempotency-Key must be at most 255 characters')
    .meta({ description: 'Unique per logical request, e.g. a UUID. Retries reuse the same key.' }),
});

export const OrderIdParamsSchema = z.strictObject({
  id: z.uuid({ error: 'id must be a UUID' }),
});

export const TransitionBodySchema = z.strictObject(
  {
    to: statusSchema('to'),
    note: z
      .string(messages('note', 'a string'))
      .trim()
      .max(500, 'note must be at most 500 characters')
      .optional(),
  },
  messages('request body', 'a JSON object'),
);

export const ListOrdersQuerySchema = z.strictObject({
  status: OrderStatusSchema.optional(),
  warehouse: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'warehouse must be a 3-letter warehouse code such as "DAL"')
    .optional(),
  limit: z.coerce
    .number({ error: 'limit must be a number' })
    .int('limit must be a whole number')
    .min(1, 'limit must be at least 1')
    .max(100, 'limit must be at most 100')
    .default(20),
  cursor: z
    .string()
    .max(500)
    .optional()
    .meta({ description: 'Opaque value from a previous response\'s "nextCursor"' }),
});

// ---------- responses ----------

const WarehouseRefSchema = z.object({ code: z.string(), name: z.string() });

export const OrderSummarySchema = z
  .object({
    id: z.uuid(),
    externalOrderId: z.string(),
    customerName: z.string(),
    shipToState: z.string(),
    status: OrderStatusSchema,
    warehouse: WarehouseRefSchema,
    createdAt: z.string().meta({ example: '2026-12-08T06:52:00.123Z' }),
    updatedAt: z.string(),
  })
  .meta({ id: 'OrderSummary' });
export type OrderSummary = z.infer<typeof OrderSummarySchema>;

export const OrderDetailSchema = OrderSummarySchema.extend({
  items: z.array(z.object({ sku: z.string(), quantity: z.number().int() })),
  events: z.array(
    z.object({
      fromStatus: OrderStatusSchema.nullable(),
      toStatus: OrderStatusSchema,
      note: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
}).meta({ id: 'OrderDetail' });
export type OrderDetail = z.infer<typeof OrderDetailSchema>;

export const OrderListSchema = z.object({
  data: z.array(OrderSummarySchema),
  nextCursor: z.string().nullable().meta({ description: 'null on the last page' }),
});
export type OrderList = z.infer<typeof OrderListSchema>;
