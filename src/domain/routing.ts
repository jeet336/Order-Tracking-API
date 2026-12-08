import { isUsStateCode, normalizeStateCode, type UsStateCode } from './usStates.js';

export type WarehouseCode = 'DAL' | 'VER' | 'OHI';

/**
 * Warehouse routing rule (documented in README and DECISIONS.md):
 *
 *   TX, OK, LA     → DAL (Dallas)
 *   CA, NV, AZ     → VER (Vernon, CA)
 *   any other state → OHI (Ohio)
 *
 * Kept as data so the rule can be read at a glance and changed in one place.
 */
export const ROUTING_RULES: readonly {
  warehouse: WarehouseCode;
  states: readonly UsStateCode[];
}[] = Object.freeze([
  Object.freeze({ warehouse: 'DAL', states: Object.freeze(['TX', 'OK', 'LA'] as const) }),
  Object.freeze({ warehouse: 'VER', states: Object.freeze(['CA', 'NV', 'AZ'] as const) }),
]);

export const DEFAULT_WAREHOUSE: WarehouseCode = 'OHI';

export class UnknownStateError extends Error {
  readonly input: string;

  constructor(input: string) {
    super(`'${input}' is not a supported US state code (expected e.g. 'TX').`);
    this.name = 'UnknownStateError';
    this.input = input;
  }
}

/**
 * Picks the warehouse for a ship-to state. Pure function.
 * Accepts any case/whitespace ("tx", " TX ") but throws for anything that is
 * not a US state code: routing garbage to the default warehouse would hide a bug.
 */
export function routeWarehouse(shipToState: string): WarehouseCode {
  const state = normalizeStateCode(shipToState);
  if (!isUsStateCode(state)) throw new UnknownStateError(shipToState);

  const rule = ROUTING_RULES.find((r) => r.states.includes(state));
  return rule?.warehouse ?? DEFAULT_WAREHOUSE;
}
