import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WAREHOUSE,
  ROUTING_RULES,
  routeWarehouse,
  UnknownStateError,
} from '../../src/domain/routing.js';
import { US_STATE_CODES } from '../../src/domain/usStates.js';

// Expected answers written out from the brief, independent of ROUTING_RULES.
describe('routeWarehouse: mapped states', () => {
  it.each([
    ['TX', 'DAL'],
    ['OK', 'DAL'],
    ['LA', 'DAL'],
    ['CA', 'VER'],
    ['NV', 'VER'],
    ['AZ', 'VER'],
  ])('routes %s to %s', (state, warehouse) => {
    expect(routeWarehouse(state)).toBe(warehouse);
  });
});

describe('routeWarehouse: everything else goes to OHI', () => {
  // Neighbours of the mapped states are the likeliest typos in a rule edit.
  it.each(['NY', 'OH', 'FL', 'WA', 'NM', 'AR', 'OR', 'UT', 'DC', 'AK', 'HI'])(
    'routes %s to OHI',
    (state) => {
      expect(routeWarehouse(state)).toBe('OHI');
    },
  );

  it('routes all 51 codes: 3 to DAL, 3 to VER, 45 to OHI', () => {
    const counts = { DAL: 0, VER: 0, OHI: 0 };
    for (const state of US_STATE_CODES) counts[routeWarehouse(state)]++;
    expect(counts).toEqual({ DAL: 3, VER: 3, OHI: 45 });
  });

  it('uses OHI as the default', () => {
    expect(DEFAULT_WAREHOUSE).toBe('OHI');
  });
});

describe('routeWarehouse: input normalization', () => {
  it.each([
    ['tx', 'DAL'],
    ['Tx', 'DAL'],
    [' la ', 'DAL'],
    ['ca\n', 'VER'],
    ['ny', 'OHI'],
  ])('treats %j like its uppercase form (→ %s)', (state, warehouse) => {
    expect(routeWarehouse(state)).toBe(warehouse);
  });
});

describe('routeWarehouse: invalid input is rejected, not routed to the default', () => {
  it.each([
    'ZZ', // not a state
    'PR', // territory: not supported yet
    'AE', // military address: not supported yet
    'Texas', // full name
    'T',
    'TXX',
    'T X',
    '',
    '   ',
  ])('throws UnknownStateError for %j', (input) => {
    expect(() => routeWarehouse(input)).toThrow(UnknownStateError);
  });

  it('keeps the original input in the error, for logs and messages', () => {
    expect(() => routeWarehouse(' zz ')).toThrow(
      expect.objectContaining({
        name: 'UnknownStateError',
        input: ' zz ',
        message: "' zz ' is not a supported US state code (expected e.g. 'TX').",
      }),
    );
  });
});

describe('ROUTING_RULES (guards for future edits)', () => {
  it('never lists a state under two warehouses', () => {
    const states = ROUTING_RULES.flatMap((r) => r.states);
    expect(new Set(states).size).toBe(states.length);
  });

  it('only lists real state codes', () => {
    for (const s of ROUTING_RULES.flatMap((r) => r.states)) expect(US_STATE_CODES).toContain(s);
  });

  it('cannot be modified at runtime', () => {
    const dal = ROUTING_RULES[0]!.states as string[];
    expect(() => dal.push('NY')).toThrow(TypeError);
    expect(routeWarehouse('NY')).toBe('OHI');
  });
});
