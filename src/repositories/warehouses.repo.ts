import type { Queryable } from '../db/queryable.js';

export interface WarehouseRow {
  id: number;
  code: string;
  name: string;
  state: string;
}

export async function listWarehouses(db: Queryable): Promise<WarehouseRow[]> {
  const { rows } = await db.query<WarehouseRow>(
    'SELECT id, code, name, state FROM warehouses ORDER BY code',
  );
  return rows;
}

export async function findWarehouseByCode(
  db: Queryable,
  code: string,
): Promise<WarehouseRow | undefined> {
  const { rows } = await db.query<WarehouseRow>(
    'SELECT id, code, name, state FROM warehouses WHERE code = $1',
    [code],
  );
  return rows[0];
}
