import type pg from 'pg';
import { isUniqueViolation } from '../db/pgErrors.js';
import type { Queryable } from '../db/queryable.js';
import { withTransaction } from '../db/transaction.js';
import { assertTransition, INITIAL_STATUS, type OrderStatus } from '../domain/orderStatus.js';
import { routeWarehouse } from '../domain/routing.js';
import { AppError } from '../errors.js';
import { decodeCursor, encodeCursor } from '../lib/cursor.js';
import { requestHash } from '../lib/requestHash.js';
import * as idempotency from '../repositories/idempotency.repo.js';
import * as orders from '../repositories/orders.repo.js';
import { findWarehouseByCode } from '../repositories/warehouses.repo.js';
import type { CreateOrderInput, OrderDetail, OrderList, OrderSummary } from '../schemas/orders.js';

// ---------- mapping DB rows → API shapes ----------

function toSummary(row: orders.OrderRow): OrderSummary {
  return {
    id: row.id,
    externalOrderId: row.external_order_id,
    customerName: row.customer_name,
    shipToState: row.ship_to_state,
    status: row.status,
    warehouse: { code: row.warehouse_code, name: row.warehouse_name },
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function loadDetail(db: Queryable, id: string): Promise<OrderDetail | undefined> {
  const row = await orders.findOrder(db, id);
  if (!row) return undefined;
  const [items, events] = await Promise.all([orders.findItems(db, id), orders.findEvents(db, id)]);
  return {
    ...toSummary(row),
    items,
    events: events.map((e) => ({
      fromStatus: e.from_status,
      toStatus: e.to_status,
      note: e.note,
      createdAt: e.created_at.toISOString(),
    })),
  };
}

function notFound(id: string): AppError {
  return new AppError(404, 'NOT_FOUND', `Order ${id} not found`);
}

// ---------- use cases ----------

export interface CreateOrderResult {
  status: number;
  body: OrderDetail;
  /** true when this is a replay of an earlier request with the same Idempotency-Key */
  replayed: boolean;
}

/**
 * Creates an order, its items and its initial event, exactly once per Idempotency-Key.
 * Everything, including claiming the key and storing the response, happens in ONE
 * transaction: if anything fails, nothing is saved and the client can safely retry.
 */
export async function createOrder(
  pool: pg.Pool,
  idempotencyKey: string,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
  // Fingerprint of the *validated* body: key order and SKU/state case don't matter.
  const hash = requestHash(input);

  return withTransaction(pool, async (client) => {
    const claimed = await idempotency.claimKey(client, idempotencyKey, hash);
    if (!claimed) {
      const stored = await idempotency.findKey(client, idempotencyKey);
      if (stored?.requestHash !== undefined && stored.requestHash !== hash) {
        throw new AppError(
          422,
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was already used with a different request body. Use a new key for a new request.',
        );
      }
      if (stored?.responseStatus == null) {
        // Can't normally happen: the response is saved in the same transaction
        // that claimed the key. Fail safe rather than create a duplicate.
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_IN_PROGRESS',
          'A request with this key is still being processed. Retry shortly.',
        );
      }
      return {
        status: stored.responseStatus,
        body: stored.responseBody as OrderDetail,
        replayed: true,
      };
    }

    const warehouseCode = routeWarehouse(input.shipToState);
    const warehouse = await findWarehouseByCode(client, warehouseCode);
    if (!warehouse) {
      // Configuration problem (seed/migration not run), not a client error.
      throw new Error(
        `Routing chose warehouse ${warehouseCode}, but it does not exist in the database`,
      );
    }

    let orderId: string;
    try {
      orderId = await orders.insertOrder(client, {
        externalOrderId: input.externalOrderId,
        customerName: input.customerName,
        shipToState: input.shipToState,
        warehouseId: warehouse.id,
      });
    } catch (err) {
      if (isUniqueViolation(err, 'orders_external_order_id_key')) {
        throw new AppError(
          409,
          'DUPLICATE_ORDER',
          `An order with externalOrderId '${input.externalOrderId}' already exists`,
        );
      }
      throw err;
    }
    await orders.insertItems(client, orderId, input.items);
    await orders.insertEvent(client, { orderId, from: null, to: INITIAL_STATUS, note: null });

    const body = (await loadDetail(client, orderId))!; // just inserted in this transaction
    await idempotency.saveResponse(client, idempotencyKey, 201, body);
    return { status: 201, body, replayed: false };
  });
}

export async function getOrder(pool: pg.Pool, id: string): Promise<OrderDetail> {
  const order = await loadDetail(pool, id);
  if (!order) throw notFound(id);
  return order;
}

export interface TransitionResult {
  order: OrderDetail;
  from: OrderStatus;
}

/**
 * Moves an order to a new status and records the event, atomically.
 * The order row is locked first, so concurrent transitions on the same order
 * run one after the other and each sees the latest status.
 * An invalid transition throws BEFORE anything is written, and the rollback
 * guarantees no event row is left behind.
 */
export async function transitionOrder(
  pool: pg.Pool,
  id: string,
  to: OrderStatus,
  note: string | undefined,
): Promise<TransitionResult> {
  return withTransaction(pool, async (client) => {
    const current = await orders.lockOrderStatus(client, id);
    if (!current) throw notFound(id);

    assertTransition(current.status, to); // throws InvalidTransitionError → 409

    await orders.updateOrderStatus(client, id, to);
    await orders.insertEvent(client, {
      orderId: id,
      from: current.status,
      to,
      note: note === undefined || note === '' ? null : note,
    });
    return { order: (await loadDetail(client, id))!, from: current.status };
  });
}

export async function listOrders(
  pool: pg.Pool,
  query: {
    status?: OrderStatus | undefined;
    warehouse?: string | undefined;
    limit: number;
    cursor?: string | undefined;
  },
): Promise<OrderList> {
  let warehouseId: number | undefined;
  if (query.warehouse !== undefined) {
    const warehouse = await findWarehouseByCode(pool, query.warehouse);
    if (!warehouse) {
      // A typo'd filter returning an empty list looks like "no orders": say so instead.
      throw AppError.validation(
        'querystring',
        'warehouse',
        `Unknown warehouse '${query.warehouse}'`,
      );
    }
    warehouseId = warehouse.id;
  }

  let after: { createdAt: string; id: string } | undefined;
  if (query.cursor !== undefined) {
    const decoded = decodeCursor(query.cursor);
    if (!decoded) {
      throw AppError.validation(
        'querystring',
        'cursor',
        'cursor is invalid; use the nextCursor value from a previous response',
      );
    }
    after = decoded;
  }

  // Fetch one extra row: if it exists, there is a next page.
  const rows = await orders.listOrders(pool, {
    status: query.status,
    warehouseId,
    after,
    limit: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    data: page.map(toSummary),
    nextCursor:
      rows.length > query.limit && last
        ? encodeCursor({ createdAt: last.cursor_created_at, id: last.id })
        : null,
  };
}
