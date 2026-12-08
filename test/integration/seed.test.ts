import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SeedResult, seedDatabase } from '../../scripts/seed-data.js';
import { createTestPool, resetDatabase } from '../helpers/testDb.js';

// TEMPORARY copies of the domain rules, until Phase 3 adds the real functions.
// Phase 3 replaces these with imports from src/domain, so the seed is checked
// against the same rules the API uses.
const ALLOWED_TRANSITIONS = new Set([
  'null->created',
  'created->allocated',
  'allocated->picked',
  'picked->packed',
  'packed->shipped',
  'shipped->delivered',
  'created->cancelled',
  'allocated->cancelled',
  'picked->cancelled',
]);
function documentedRoute(state: string): string {
  if (['TX', 'OK', 'LA'].includes(state)) return 'DAL';
  if (['CA', 'NV', 'AZ'].includes(state)) return 'VER';
  return 'OHI';
}

interface OrderRow {
  id: string;
  external_order_id: string;
  ship_to_state: string;
  status: string;
  warehouse: string;
  created_at: Date;
  updated_at: Date;
}
interface EventRow {
  order_id: string;
  from_status: string | null;
  to_status: string;
  created_at: Date;
}

let pool: pg.Pool;
let first: SeedResult;
let second: SeedResult;
let countsAfterFirst: Counts;
let countsAfterSecond: Counts;
let orders: OrderRow[];
let events: EventRow[];

interface Counts {
  warehouses: number;
  orders: number;
  items: number;
  events: number;
}

async function counts(): Promise<Counts> {
  const { rows } = await pool.query<Counts>(`SELECT
    (SELECT count(*)::int FROM warehouses) AS warehouses,
    (SELECT count(*)::int FROM orders) AS orders,
    (SELECT count(*)::int FROM order_items) AS items,
    (SELECT count(*)::int FROM order_events) AS events`);
  return rows[0]!; // count(*) always returns exactly one row
}

beforeAll(async () => {
  pool = createTestPool();
  await resetDatabase(pool);

  first = await seedDatabase(pool);
  countsAfterFirst = await counts();
  second = await seedDatabase(pool);
  countsAfterSecond = await counts();

  orders = (
    await pool.query<OrderRow>(`SELECT o.id, o.external_order_id, o.ship_to_state, o.status,
      w.code AS warehouse, o.created_at, o.updated_at
      FROM orders o JOIN warehouses w ON w.id = o.warehouse_id`)
  ).rows;
  events = (
    await pool.query<EventRow>(
      'SELECT order_id, from_status, to_status, created_at FROM order_events ORDER BY id',
    )
  ).rows;
});

afterAll(async () => {
  await resetDatabase(pool);
  await pool.end();
});

describe('seed', () => {
  it('inserts 3 warehouses and 20 orders the first time', () => {
    expect(first).toEqual({ warehouses: 3, ordersInserted: 20, ordersSkipped: 0 });
  });

  it('is idempotent: a second run inserts nothing and row counts do not change', () => {
    expect(second).toEqual({ warehouses: 3, ordersInserted: 0, ordersSkipped: 20 });
    expect(countsAfterSecond).toEqual(countsAfterFirst);
  });

  it('uses every status and every warehouse', () => {
    expect(new Set(orders.map((o) => o.status))).toEqual(
      new Set(['created', 'allocated', 'picked', 'packed', 'shipped', 'delivered', 'cancelled']),
    );
    expect(new Set(orders.map((o) => o.warehouse))).toEqual(new Set(['DAL', 'VER', 'OHI']));
  });

  it('exercises every routing rule, and every order follows it', () => {
    const states = new Set(orders.map((o) => o.ship_to_state));
    for (const s of ['TX', 'OK', 'LA', 'CA', 'NV', 'AZ']) expect(states).toContain(s);
    expect([...states].some((s) => documentedRoute(s) === 'OHI')).toBe(true);

    for (const o of orders) {
      expect(`${o.external_order_id}: ${o.warehouse}`).toBe(
        `${o.external_order_id}: ${documentedRoute(o.ship_to_state)}`,
      );
    }
  });

  it('covers every allowed cancel path (from created, allocated and picked)', () => {
    const cancelledFrom = events
      .filter((e) => e.to_status === 'cancelled')
      .map((e) => e.from_status);
    expect(new Set(cancelledFrom)).toEqual(new Set(['created', 'allocated', 'picked']));
  });

  it('gives every order a valid, complete, time-ordered event history', () => {
    const now = Date.now();
    for (const order of orders) {
      const history = events.filter((e) => e.order_id === order.id);
      const label = order.external_order_id;

      expect(history.length, label).toBeGreaterThan(0);
      expect(history[0], label).toMatchObject({ from_status: null, to_status: 'created' });

      history.forEach((e, i) => {
        expect(
          ALLOWED_TRANSITIONS.has(`${e.from_status}->${e.to_status}`),
          `${label}: ${e.from_status}->${e.to_status}`,
        ).toBe(true);
        if (i > 0) {
          const prev = history[i - 1]!;
          expect(e.from_status, `${label}: chain broken at event ${i}`).toBe(prev.to_status);
          expect(
            e.created_at.getTime(),
            `${label}: event ${i} out of time order`,
          ).toBeGreaterThanOrEqual(prev.created_at.getTime());
        }
        expect(e.created_at.getTime(), `${label}: event in the future`).toBeLessThanOrEqual(now);
      });

      const last = history.at(-1)!;
      expect(last.to_status, `${label}: last event must match current status`).toBe(order.status);
      expect(order.created_at, label).toEqual(history[0]!.created_at);
      expect(order.updated_at, label).toEqual(last.created_at);
    }
  });
});
