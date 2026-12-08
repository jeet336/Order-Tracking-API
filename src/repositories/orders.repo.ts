import type { Queryable } from '../db/queryable.js';
import type { OrderStatus } from '../domain/orderStatus.js';

export interface OrderRow {
  id: string;
  external_order_id: string;
  customer_name: string;
  ship_to_state: string;
  status: OrderStatus;
  created_at: Date;
  updated_at: Date;
  warehouse_code: string;
  warehouse_name: string;
}

export interface OrderItemRow {
  sku: string;
  quantity: number;
}

export interface OrderEventRow {
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  note: string | null;
  created_at: Date;
}

/** A list row also carries its exact created_at as text, for the pagination cursor. */
export interface OrderListRow extends OrderRow {
  cursor_created_at: string;
}

const ORDER_COLUMNS = `
  o.id, o.external_order_id, o.customer_name, o.ship_to_state, o.status,
  o.created_at, o.updated_at, w.code AS warehouse_code, w.name AS warehouse_name`;

export async function insertOrder(
  db: Queryable,
  order: {
    externalOrderId: string;
    customerName: string;
    shipToState: string;
    warehouseId: number;
  },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orders (external_order_id, customer_name, ship_to_state, warehouse_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [order.externalOrderId, order.customerName, order.shipToState, order.warehouseId],
  );
  return rows[0]!.id; // INSERT ... RETURNING always returns the inserted row
}

/** All lines in ONE statement: unnest() turns the two arrays into rows. */
export async function insertItems(
  db: Queryable,
  orderId: string,
  items: readonly OrderItemRow[],
): Promise<void> {
  await db.query(
    `INSERT INTO order_items (order_id, sku, quantity)
     SELECT $1, sku, quantity FROM unnest($2::text[], $3::int[]) AS t(sku, quantity)`,
    [orderId, items.map((i) => i.sku), items.map((i) => i.quantity)],
  );
}

export async function insertEvent(
  db: Queryable,
  event: { orderId: string; from: OrderStatus | null; to: OrderStatus; note: string | null },
): Promise<void> {
  await db.query(
    'INSERT INTO order_events (order_id, from_status, to_status, note) VALUES ($1, $2, $3, $4)',
    [event.orderId, event.from, event.to, event.note],
  );
}

export async function findOrder(db: Queryable, id: string): Promise<OrderRow | undefined> {
  const { rows } = await db.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o JOIN warehouses w ON w.id = o.warehouse_id WHERE o.id = $1`,
    [id],
  );
  return rows[0];
}

export async function findItems(db: Queryable, orderId: string): Promise<OrderItemRow[]> {
  const { rows } = await db.query<OrderItemRow>(
    'SELECT sku, quantity FROM order_items WHERE order_id = $1 ORDER BY id',
    [orderId],
  );
  return rows;
}

export async function findEvents(db: Queryable, orderId: string): Promise<OrderEventRow[]> {
  // Ordered by id, not created_at: events written in one transaction share now().
  const { rows } = await db.query<OrderEventRow>(
    `SELECT from_status, to_status, note, created_at FROM order_events
     WHERE order_id = $1 ORDER BY id`,
    [orderId],
  );
  return rows;
}

/**
 * Reads the order's status AND locks its row until the transaction ends.
 * A second transaction doing the same for this order waits here, then reads
 * the status the first one committed. This is what stops two simultaneous
 * transitions (e.g. "cancel" and "pack") from both succeeding.
 */
export async function lockOrderStatus(
  db: Queryable,
  id: string,
): Promise<{ status: OrderStatus } | undefined> {
  const { rows } = await db.query<{ status: OrderStatus }>(
    'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
    [id],
  );
  return rows[0];
}

/** updated_at is maintained by the orders_set_updated_at trigger. */
export async function updateOrderStatus(
  db: Queryable,
  id: string,
  status: OrderStatus,
): Promise<void> {
  await db.query('UPDATE orders SET status = $2 WHERE id = $1', [id, status]);
}

export async function listOrders(
  db: Queryable,
  filter: {
    status?: OrderStatus | undefined;
    warehouseId?: number | undefined;
    after?: { createdAt: string; id: string } | undefined;
    limit: number;
  },
): Promise<OrderListRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const param = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filter.status !== undefined) where.push(`o.status = ${param(filter.status)}`);
  if (filter.warehouseId !== undefined) where.push(`o.warehouse_id = ${param(filter.warehouseId)}`);
  if (filter.after !== undefined) {
    // Keyset pagination: everything strictly "older" than the last row we returned.
    where.push(
      `(o.created_at, o.id) < (${param(filter.after.createdAt)}::timestamptz, ${param(filter.after.id)}::uuid)`,
    );
  }

  const { rows } = await db.query<OrderListRow>(
    `SELECT ${ORDER_COLUMNS},
       to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
     FROM orders o JOIN warehouses w ON w.id = o.warehouse_id
     ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT ${param(filter.limit)}`,
    params,
  );
  return rows;
}
