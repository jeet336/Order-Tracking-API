/**
 * These tests talk to Postgres directly (no API), to prove the database itself
 * rejects bad data, even if a bug or a manual SQL fix bypasses the app's validation.
 * Each test checks the SQLSTATE code AND the constraint name, so it proves which
 * rule fired, not just that "something failed".
 */
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ORDER_STATUSES } from '../../src/domain/orderStatus.js';
import { createTestPool, resetDatabase } from '../helpers/testDb.js';

// Postgres error codes (SQLSTATE)
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

let pool: pg.Pool;

async function rejectsWith(query: Promise<unknown>, code: string, constraint: string) {
  await expect(query).rejects.toMatchObject({ code, constraint });
}

async function insertWarehouse(code = 'DAL'): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO warehouses (code, name, state) VALUES ($1, 'Test DC', 'TX') RETURNING id`,
    [code],
  );
  return rows[0]!.id;
}

async function insertOrder(warehouseId: number, externalOrderId = 'WEB-1'): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orders (external_order_id, customer_name, ship_to_state, warehouse_id)
     VALUES ($1, 'Test Customer', 'TX', $2) RETURNING id`,
    [externalOrderId, warehouseId],
  );
  return rows[0]!.id;
}

function insertItem(orderId: string, sku: string, quantity: number) {
  return pool.query('INSERT INTO order_items (order_id, sku, quantity) VALUES ($1, $2, $3)', [
    orderId,
    sku,
    quantity,
  ]);
}

function insertEvent(orderId: string, from: string | null, to: string) {
  return pool.query(
    'INSERT INTO order_events (order_id, from_status, to_status) VALUES ($1, $2, $3)',
    [orderId, from, to],
  );
}

beforeAll(() => {
  pool = createTestPool();
});
afterAll(async () => {
  await pool.end();
});

let warehouseId: number;
let orderId: string;
beforeEach(async () => {
  await resetDatabase(pool);
  warehouseId = await insertWarehouse();
  orderId = await insertOrder(warehouseId);
});

describe('orders', () => {
  it('rejects a duplicate external_order_id', async () => {
    await rejectsWith(
      insertOrder(warehouseId, 'WEB-1'),
      UNIQUE_VIOLATION,
      'orders_external_order_id_key',
    );
  });

  it('rejects a status outside the allowed list', async () => {
    await rejectsWith(
      pool.query(`UPDATE orders SET status = 'lost' WHERE id = $1`, [orderId]),
      CHECK_VIOLATION,
      'order_status_valid',
    );
  });

  it('rejects a lowercase ship_to_state', async () => {
    await rejectsWith(
      pool.query(`UPDATE orders SET ship_to_state = 'tx' WHERE id = $1`, [orderId]),
      CHECK_VIOLATION,
      'orders_ship_to_state_format',
    );
  });

  it('rejects an order pointing at a warehouse that does not exist', async () => {
    await rejectsWith(
      insertOrder(999_999, 'WEB-2'),
      FOREIGN_KEY_VIOLATION,
      'orders_warehouse_id_fkey',
    );
  });

  it('defaults status to created', async () => {
    const { rows } = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    expect(rows[0]).toEqual({ status: 'created' });
  });
});

describe('orders.updated_at (trigger)', () => {
  const past = '2026-01-01T00:00:00Z';

  // Back-date the order at INSERT time. (Back-dating with an UPDATE doesn't work:
  // the trigger fires on that UPDATE and resets updated_at to now(). An earlier
  // version of this test did exactly that and passed for the wrong reason.)
  beforeEach(async () => {
    await resetDatabase(pool);
    warehouseId = await insertWarehouse();
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO orders (external_order_id, customer_name, ship_to_state, warehouse_id, created_at, updated_at)
       VALUES ('WEB-OLD', 'Test Customer', 'TX', $1, $2, $2) RETURNING id`,
      [warehouseId, past],
    );
    orderId = rows[0]!.id;

    // Precondition: if this fails, the tests below would pass trivially.
    expect((await timestamps()).updated_at.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  async function timestamps() {
    const { rows } = await pool.query<{ created_at: Date; updated_at: Date; now: Date }>(
      'SELECT created_at, updated_at, now() AS now FROM orders WHERE id = $1',
      [orderId],
    );
    return rows[0]!;
  }

  it('is bumped by any real change, even one that does not mention updated_at', async () => {
    await pool.query(`UPDATE orders SET status = 'allocated' WHERE id = $1`, [orderId]);

    const t = await timestamps();
    expect(t.created_at.toISOString()).toBe('2026-01-01T00:00:00.000Z'); // untouched
    expect(t.updated_at.getTime()).toBeGreaterThan(new Date(past).getTime());
    expect(Math.abs(t.now.getTime() - t.updated_at.getTime())).toBeLessThan(60_000);
  });

  it('cannot be set by hand to a stale value: the trigger overrides it', async () => {
    await pool.query(`UPDATE orders SET status = 'allocated', updated_at = $1 WHERE id = $2`, [
      past,
      orderId,
    ]);
    const t = await timestamps();
    expect(t.updated_at.getTime()).toBeGreaterThan(new Date(past).getTime());
  });

  it('is NOT bumped by an update that changes nothing', async () => {
    await pool.query('UPDATE orders SET status = status WHERE id = $1', [orderId]);
    const t = await timestamps();
    expect(t.updated_at.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('order_items', () => {
  it('rejects quantity 0', async () => {
    await rejectsWith(
      insertItem(orderId, 'TEE-BLK-M', 0),
      CHECK_VIOLATION,
      'order_items_quantity_positive',
    );
  });

  it('rejects a negative quantity', async () => {
    await rejectsWith(
      insertItem(orderId, 'TEE-BLK-M', -3),
      CHECK_VIOLATION,
      'order_items_quantity_positive',
    );
  });

  it('rejects the same SKU twice on one order', async () => {
    await insertItem(orderId, 'TEE-BLK-M', 1);
    await rejectsWith(
      insertItem(orderId, 'TEE-BLK-M', 2),
      UNIQUE_VIOLATION,
      'order_items_order_id_sku_key',
    );
  });

  it('allows the same SKU on two different orders', async () => {
    const otherOrderId = await insertOrder(warehouseId, 'WEB-2');
    await insertItem(orderId, 'TEE-BLK-M', 1);
    await expect(insertItem(otherOrderId, 'TEE-BLK-M', 1)).resolves.toBeDefined();
  });

  it('rejects an item pointing at an order that does not exist', async () => {
    await rejectsWith(
      insertItem('00000000-0000-4000-8000-000000000000', 'TEE-BLK-M', 1),
      FOREIGN_KEY_VIOLATION,
      'order_items_order_id_fkey',
    );
  });

  it('rejects a lowercase SKU (so "tee-blk-m" cannot duplicate "TEE-BLK-M")', async () => {
    await rejectsWith(
      insertItem(orderId, 'tee-blk-m', 1),
      CHECK_VIOLATION,
      'order_items_sku_format',
    );
  });
});

describe('order_events', () => {
  it('accepts the initial NULL -> created event', async () => {
    await expect(insertEvent(orderId, null, 'created')).resolves.toBeDefined();
  });

  it('rejects a status outside the allowed list in to_status and in from_status', async () => {
    await rejectsWith(
      insertEvent(orderId, 'created', 'teleported'),
      CHECK_VIOLATION,
      'order_status_valid',
    );
    await rejectsWith(
      insertEvent(orderId, 'misplaced', 'allocated'),
      CHECK_VIOLATION,
      'order_status_valid',
    );
  });

  it('allows a NULL from_status only for the initial "created" event', async () => {
    await rejectsWith(
      insertEvent(orderId, null, 'allocated'),
      CHECK_VIOLATION,
      'order_events_initial_event',
    );
  });

  it('rejects any transition back INTO created', async () => {
    await rejectsWith(
      insertEvent(orderId, 'allocated', 'created'),
      CHECK_VIOLATION,
      'order_events_initial_event',
    );
  });

  it('rejects a second initial event for the same order', async () => {
    await insertEvent(orderId, null, 'created');
    await rejectsWith(
      insertEvent(orderId, null, 'created'),
      UNIQUE_VIOLATION,
      'order_events_one_initial_event_per_order',
    );
  });

  it('rejects an event that does not change the status', async () => {
    await rejectsWith(
      insertEvent(orderId, 'picked', 'picked'),
      CHECK_VIOLATION,
      'order_events_status_changes',
    );
  });
});

describe('ON DELETE behavior', () => {
  it('RESTRICT: a warehouse with orders cannot be deleted', async () => {
    await rejectsWith(
      pool.query('DELETE FROM warehouses WHERE id = $1', [warehouseId]),
      FOREIGN_KEY_VIOLATION,
      'orders_warehouse_id_fkey',
    );
  });

  it('RESTRICT: an order with history cannot be deleted, and its items stay', async () => {
    await insertItem(orderId, 'TEE-BLK-M', 1);
    await insertEvent(orderId, null, 'created');

    await rejectsWith(
      pool.query('DELETE FROM orders WHERE id = $1', [orderId]),
      FOREIGN_KEY_VIOLATION,
      'order_events_order_id_fkey',
    );
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM order_items');
    expect(rows[0]).toEqual({ n: 1 });
  });

  it('CASCADE: deleting an order (after its events) removes its items', async () => {
    await insertItem(orderId, 'TEE-BLK-M', 1);
    await insertItem(orderId, 'MUG-12OZ', 2);
    await insertEvent(orderId, null, 'created');

    await pool.query('DELETE FROM order_events WHERE order_id = $1', [orderId]);
    await pool.query('DELETE FROM orders WHERE id = $1', [orderId]);

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM order_items');
    expect(rows[0]).toEqual({ n: 0 });
  });
});

describe('idempotency_keys', () => {
  const hash = 'a'.repeat(64);

  it('rejects a response status without a response body', async () => {
    await rejectsWith(
      pool.query(
        `INSERT INTO idempotency_keys (key, request_hash, response_status) VALUES ('k1', $1, 201)`,
        [hash],
      ),
      CHECK_VIOLATION,
      'idempotency_keys_response_complete',
    );
  });

  it('rejects a request hash that is not SHA-256 hex', async () => {
    await rejectsWith(
      pool.query(`INSERT INTO idempotency_keys (key, request_hash) VALUES ('k1', 'not-a-hash')`),
      CHECK_VIOLATION,
      'idempotency_keys_request_hash_format',
    );
  });

  it('rejects a duplicate key', async () => {
    await pool.query(`INSERT INTO idempotency_keys (key, request_hash) VALUES ('k1', $1)`, [hash]);
    await rejectsWith(
      pool.query(`INSERT INTO idempotency_keys (key, request_hash) VALUES ('k1', $1)`, [hash]),
      UNIQUE_VIOLATION,
      'idempotency_keys_pkey',
    );
  });
});

describe('database vs TypeScript drift', () => {
  // The status list lives in two places: the order_status domain (SQL) and
  // ORDER_STATUSES (TypeScript). No compiler checks across that boundary, so this test does.
  it('the order_status domain allows exactly ORDER_STATUSES, in the same order', async () => {
    const { rows } = await pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c JOIN pg_type t ON t.oid = c.contypid
       WHERE t.typname = 'order_status' AND c.conname = 'order_status_valid'`,
    );
    // e.g. CHECK ((VALUE = ANY (ARRAY['created'::text, 'allocated'::text, ...])))
    const dbValues = [...rows[0]!.def.matchAll(/'([^']+)'::text/g)].map((m) => m[1]);

    expect(dbValues).toEqual([...ORDER_STATUSES]);
  });
});
