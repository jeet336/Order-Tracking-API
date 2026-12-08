import type pg from 'pg';

/**
 * Seed data: 3 warehouses and 20 realistic orders.
 *
 * Coverage, on purpose:
 * - every status: created 3, allocated 3, picked 3, packed 2, shipped 3, delivered 3, cancelled 3
 *   (cancelled once each from created, allocated and picked: every allowed cancel path)
 * - every routing rule: TX/OK/LA -> DAL, CA/NV/AZ -> VER, and 9 other states -> OHI
 * - two B2B orders with large quantities next to normal consumer orders
 *
 * Each order gets a full event history that only uses allowed transitions:
 * NULL -> created -> allocated -> ... up to its current status.
 *
 * NOTE: the warehouse per order is written out here as data. Phase 3 adds the
 * routing function; the seed test checks this data against the documented rule.
 */

type Status = 'created' | 'allocated' | 'picked' | 'packed' | 'shipped' | 'delivered' | 'cancelled';
type CancellableFrom = 'created' | 'allocated' | 'picked';
type WarehouseCode = 'DAL' | 'VER' | 'OHI';

export const SEED_WAREHOUSES = [
  { code: 'DAL', name: 'Dallas Fulfillment Center', state: 'TX' },
  { code: 'VER', name: 'Vernon Fulfillment Center', state: 'CA' },
  { code: 'OHI', name: 'Ohio Fulfillment Center', state: 'OH' },
] as const satisfies readonly { code: WarehouseCode; name: string; state: string }[];

interface SeedOrder {
  externalOrderId: string;
  customerName: string;
  shipToState: string;
  warehouse: WarehouseCode;
  status: Status;
  /** Only for cancelled orders: the status it was cancelled from. */
  cancelledFrom?: CancellableFrom;
  cancelReason?: string;
  /** When the order was placed, in hours before the seed runs. */
  placedHoursAgo: number;
  items: { sku: string; quantity: number }[];
}

// prettier-ignore
export const SEED_ORDERS: readonly SeedOrder[] = [
  { externalOrderId: 'WEB-100231', customerName: 'Maria Gonzalez', shipToState: 'TX', warehouse: 'DAL', status: 'delivered', placedHoursAgo: 288,
    items: [{ sku: 'TEE-ORG-BLK-M', quantity: 2 }, { sku: 'MUG-CER-12OZ', quantity: 1 }] },
  { externalOrderId: 'WEB-100232', customerName: 'James Whitfield', shipToState: 'OK', warehouse: 'DAL', status: 'shipped', placedHoursAgo: 72,
    items: [{ sku: 'HOODIE-GRY-L', quantity: 1 }] },
  { externalOrderId: 'WEB-100233', customerName: 'Danielle Fontenot', shipToState: 'LA', warehouse: 'DAL', status: 'picked', placedHoursAgo: 24,
    items: [{ sku: 'CANDLE-SOY-8OZ', quantity: 3 }, { sku: 'TOTE-CNV-NAT', quantity: 1 }] },
  { externalOrderId: 'WEB-100234', customerName: 'Kevin Tran', shipToState: 'CA', warehouse: 'VER', status: 'delivered', placedHoursAgo: 216,
    items: [{ sku: 'BOTTLE-SS-750', quantity: 2 }] },
  { externalOrderId: 'WEB-100235', customerName: 'Aisha Rahman', shipToState: 'NV', warehouse: 'VER', status: 'packed', placedHoursAgo: 26,
    items: [{ sku: 'SOCK-WOOL-3PK', quantity: 2 }, { sku: 'CAP-NAVY-OS', quantity: 1 }] },
  { externalOrderId: 'WEB-100236', customerName: 'Luis Ortega', shipToState: 'AZ', warehouse: 'VER', status: 'allocated', placedHoursAgo: 12,
    items: [{ sku: 'JOURNAL-A5-DOT', quantity: 4 }] },
  { externalOrderId: 'WEB-100237', customerName: 'Hannah Becker', shipToState: 'NY', warehouse: 'OHI', status: 'created', placedHoursAgo: 2,
    items: [{ sku: 'TEE-ORG-WHT-S', quantity: 1 }] },
  { externalOrderId: 'WEB-100238', customerName: 'Marcus Johnson', shipToState: 'OH', warehouse: 'OHI', status: 'shipped', placedHoursAgo: 48,
    items: [{ sku: 'MUG-CER-12OZ', quantity: 2 }, { sku: 'CANDLE-SOY-8OZ', quantity: 1 }] },
  { externalOrderId: 'WEB-100239', customerName: 'Priya Patel', shipToState: 'FL', warehouse: 'OHI', status: 'cancelled', cancelledFrom: 'created',
    cancelReason: 'Customer requested cancellation', placedHoursAgo: 120,
    items: [{ sku: 'TOTE-CNV-NAT', quantity: 2 }] },
  { externalOrderId: 'WEB-100240', customerName: 'Ethan Clarke', shipToState: 'WA', warehouse: 'OHI', status: 'allocated', placedHoursAgo: 10,
    items: [{ sku: 'HOODIE-GRY-M', quantity: 1 }] },
  { externalOrderId: 'B2B-55012', customerName: 'Ridgeline Outdoor Supply', shipToState: 'CO', warehouse: 'OHI', status: 'delivered', placedHoursAgo: 360,
    items: [{ sku: 'BOTTLE-SS-750', quantity: 48 }, { sku: 'CAP-NAVY-OS', quantity: 24 }] },
  { externalOrderId: 'WEB-100241', customerName: 'Sofia Rossi', shipToState: 'IL', warehouse: 'OHI', status: 'picked', placedHoursAgo: 19,
    items: [{ sku: 'SOCK-WOOL-3PK', quantity: 1 }] },
  { externalOrderId: 'WEB-100242', customerName: 'Tyrone Brooks', shipToState: 'TX', warehouse: 'DAL', status: 'cancelled', cancelledFrom: 'allocated',
    cancelReason: 'Payment authorization failed', placedHoursAgo: 96,
    items: [{ sku: 'PHONECASE-15-CLR', quantity: 1 }] },
  { externalOrderId: 'WEB-100243', customerName: 'Emily Nguyen', shipToState: 'CA', warehouse: 'VER', status: 'created', placedHoursAgo: 1,
    items: [{ sku: 'TEE-ORG-BLK-L', quantity: 3 }] },
  { externalOrderId: 'WEB-100244', customerName: 'Robert Kim', shipToState: 'GA', warehouse: 'OHI', status: 'packed', placedHoursAgo: 29,
    items: [{ sku: 'JOURNAL-A5-DOT', quantity: 2 }, { sku: 'MUG-CER-12OZ', quantity: 1 }] },
  { externalOrderId: 'WEB-100245', customerName: 'Olivia Martinez', shipToState: 'AZ', warehouse: 'VER', status: 'shipped', placedHoursAgo: 60,
    items: [{ sku: 'CANDLE-SOY-8OZ', quantity: 6 }] },
  { externalOrderId: 'WEB-100246', customerName: 'Daniel Okafor', shipToState: 'MA', warehouse: 'OHI', status: 'cancelled', cancelledFrom: 'picked',
    cancelReason: 'Address failed carrier validation', placedHoursAgo: 144,
    items: [{ sku: 'HOODIE-GRY-XL', quantity: 1 }] },
  { externalOrderId: 'B2B-55013', customerName: 'Lone Star Gift Co.', shipToState: 'TX', warehouse: 'DAL', status: 'allocated', placedHoursAgo: 14,
    items: [{ sku: 'TOTE-CNV-NAT', quantity: 36 }] },
  { externalOrderId: 'WEB-100247', customerName: 'Grace Liu', shipToState: 'PA', warehouse: 'OHI', status: 'created', placedHoursAgo: 0.5,
    items: [{ sku: 'BOTTLE-SS-750', quantity: 1 }] },
  { externalOrderId: 'WEB-100248', customerName: 'Samuel Reyes', shipToState: 'LA', warehouse: 'DAL', status: 'picked', placedHoursAgo: 36,
    items: [{ sku: 'CAP-NAVY-OS', quantity: 2 }, { sku: 'TEE-ORG-BLK-M', quantity: 1 }] },
];

const HAPPY_PATH = ['created', 'allocated', 'picked', 'packed', 'shipped', 'delivered'] as const;

/** Hours after the order was placed at which it reached each status. */
const HOURS_TO_REACH: Record<Status, number> = {
  created: 0,
  allocated: 1,
  picked: 5,
  packed: 7,
  shipped: 20,
  delivered: 72,
  cancelled: 0, // computed from the status it was cancelled from
};

interface SeedEvent {
  from: Status | null;
  to: Status;
  note: string;
  at: Date;
}

/** Builds the event history that leads to the order's current status. */
export function historyFor(order: SeedOrder, now: Date): SeedEvent[] {
  const placedAt = now.getTime() - order.placedHoursAgo * 3_600_000;
  const target = order.status === 'cancelled' ? order.cancelledFrom : order.status;
  if (target === undefined) {
    throw new Error(`${order.externalOrderId}: cancelled orders need cancelledFrom`);
  }

  const path: Status[] = HAPPY_PATH.slice(0, HAPPY_PATH.indexOf(target) + 1);
  const notes: Record<Status, string> = {
    created: 'Order received',
    allocated: `Inventory reserved at ${order.warehouse}`,
    picked: 'Picked',
    packed: 'Packed and labeled',
    shipped: 'Handed to carrier',
    delivered: 'Delivered',
    cancelled: order.cancelReason ?? 'Cancelled',
  };

  const events: SeedEvent[] = path.map((to, i) => ({
    from: i === 0 ? null : (path[i - 1] ?? null),
    to,
    note: notes[to],
    at: new Date(placedAt + HOURS_TO_REACH[to] * 3_600_000),
  }));
  if (order.status === 'cancelled') {
    events.push({
      from: target,
      to: 'cancelled',
      note: notes.cancelled,
      at: new Date(placedAt + (HOURS_TO_REACH[target] + 2) * 3_600_000),
    });
  }

  const last = events.at(-1);
  if (last && last.at > now) {
    throw new Error(
      `${order.externalOrderId}: history ends in the future; increase placedHoursAgo`,
    );
  }
  return events;
}

export interface SeedResult {
  warehouses: number;
  ordersInserted: number;
  ordersSkipped: number;
}

/**
 * Inserts the seed data in ONE transaction. Safe to run repeatedly:
 * warehouses are upserted by code, orders are skipped if their
 * external_order_id already exists (ON CONFLICT DO NOTHING).
 */
export async function seedDatabase(pool: pg.Pool, now = new Date()): Promise<SeedResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const warehouseIds = new Map<string, number>();
    for (const w of SEED_WAREHOUSES) {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO warehouses (code, name, state) VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, state = EXCLUDED.state
         RETURNING id`,
        [w.code, w.name, w.state],
      );
      warehouseIds.set(w.code, rows[0]!.id);
    }

    let ordersInserted = 0;
    for (const order of SEED_ORDERS) {
      const events = historyFor(order, now);
      const first = events[0]!;
      const last = events.at(-1)!;

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO orders
           (external_order_id, customer_name, ship_to_state, status, warehouse_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (external_order_id) DO NOTHING
         RETURNING id`,
        [
          order.externalOrderId,
          order.customerName,
          order.shipToState,
          order.status,
          warehouseIds.get(order.warehouse),
          first.at,
          last.at,
        ],
      );
      const orderId = inserted.rows[0]?.id;
      if (orderId === undefined) continue; // already seeded

      for (const item of order.items) {
        await client.query(
          'INSERT INTO order_items (order_id, sku, quantity) VALUES ($1, $2, $3)',
          [orderId, item.sku, item.quantity],
        );
      }
      for (const e of events) {
        await client.query(
          `INSERT INTO order_events (order_id, from_status, to_status, note, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderId, e.from, e.to, e.note, e.at],
        );
      }
      ordersInserted++;
    }

    await client.query('COMMIT');
    return {
      warehouses: warehouseIds.size,
      ordersInserted,
      ordersSkipped: SEED_ORDERS.length - ordersInserted,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
