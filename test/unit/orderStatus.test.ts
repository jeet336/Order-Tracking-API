import { describe, expect, it } from 'vitest';
import {
  allowedNextStatuses,
  assertTransition,
  canTransition,
  INITIAL_STATUS,
  InvalidTransitionError,
  isOrderStatus,
  isTerminal,
  ORDER_STATUSES,
  type OrderStatus,
} from '../../src/domain/orderStatus.js';

// The expected answers, copied by hand from the brief. Deliberately NOT derived
// from the implementation: a test that reuses the code's own table can't catch
// a mistake in that table.
const STATUSES_FROM_BRIEF = [
  'created',
  'allocated',
  'picked',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
] as const;
const ALLOWED_FROM_BRIEF = new Set([
  'created → allocated',
  'allocated → picked',
  'picked → packed',
  'packed → shipped',
  'shipped → delivered',
  'created → cancelled',
  'allocated → cancelled',
  'picked → cancelled',
]);

const ALL_PAIRS = STATUSES_FROM_BRIEF.flatMap((from) =>
  STATUSES_FROM_BRIEF.map((to) => ({
    from,
    to,
    allowed: ALLOWED_FROM_BRIEF.has(`${from} → ${to}`),
  })),
);
const ALLOWED_PAIRS = ALL_PAIRS.filter((p) => p.allowed);
const BLOCKED_PAIRS = ALL_PAIRS.filter((p) => !p.allowed);

describe('status list', () => {
  it('matches the brief, in lifecycle order', () => {
    expect(ORDER_STATUSES).toEqual(STATUSES_FROM_BRIEF);
  });

  it('starts every order as created', () => {
    expect(INITIAL_STATUS).toBe('created');
  });

  it('enumerates all 49 pairs: 8 allowed, 41 blocked', () => {
    expect(ALL_PAIRS).toHaveLength(49);
    expect(ALLOWED_PAIRS).toHaveLength(8);
    expect(BLOCKED_PAIRS).toHaveLength(41);
  });
});

describe('allowed transitions', () => {
  it.each(ALLOWED_PAIRS)('allows $from → $to', ({ from, to }) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertTransition(from, to)).not.toThrow();
  });
});

describe('blocked transitions', () => {
  it.each(BLOCKED_PAIRS)('blocks $from → $to', ({ from, to }) => {
    expect(canTransition(from, to)).toBe(false);

    let thrown: unknown;
    try {
      assertTransition(from, to);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InvalidTransitionError);
    expect(thrown).toMatchObject({ name: 'InvalidTransitionError', from, to });
  });
});

describe('InvalidTransitionError message', () => {
  function errorFor(from: OrderStatus, to: OrderStatus): InvalidTransitionError {
    try {
      assertTransition(from, to);
    } catch (err) {
      if (err instanceof InvalidTransitionError) return err;
    }
    throw new Error(`expected ${from} → ${to} to be blocked`);
  }

  it('names both statuses and what is allowed instead', () => {
    const err = errorFor('shipped', 'cancelled');
    expect(err.message).toBe(
      "Cannot transition order from 'shipped' to 'cancelled'. Allowed next statuses: delivered.",
    );
    expect(err.allowed).toEqual(['delivered']);
  });

  it('lists several options when there are several', () => {
    expect(errorFor('created', 'shipped').message).toBe(
      "Cannot transition order from 'created' to 'shipped'. Allowed next statuses: allocated, cancelled.",
    );
  });

  it('explains a final status', () => {
    const err = errorFor('delivered', 'shipped');
    expect(err.message).toBe(
      "Cannot transition order from 'delivered' to 'shipped'. Allowed next statuses: none ('delivered' is a final status).",
    );
    expect(err.allowed).toEqual([]);
  });

  it('is a real Error (stack trace, instanceof Error)', () => {
    const err = errorFor('packed', 'cancelled');
    expect(err).toBeInstanceOf(Error);
    expect(err.stack).toContain('InvalidTransitionError');
  });
});

describe('lifecycle properties', () => {
  it('can walk the full happy path from created to delivered', () => {
    const path: OrderStatus[] = [
      'created',
      'allocated',
      'picked',
      'packed',
      'shipped',
      'delivered',
    ];
    for (let i = 1; i < path.length; i++) {
      expect(canTransition(path[i - 1]!, path[i]!), `${path[i - 1]} → ${path[i]}`).toBe(true);
    }
  });

  it('never allows a transition back into created', () => {
    for (const from of STATUSES_FROM_BRIEF) expect(canTransition(from, 'created')).toBe(false);
  });

  it('treats exactly delivered and cancelled as final', () => {
    const terminal = STATUSES_FROM_BRIEF.filter((s) => isTerminal(s));
    expect(terminal).toEqual(['delivered', 'cancelled']);
  });

  it('only allows cancelling before the order is packed', () => {
    const canCancel = STATUSES_FROM_BRIEF.filter((s) => canTransition(s, 'cancelled'));
    expect(canCancel).toEqual(['created', 'allocated', 'picked']);
  });
});

describe('isOrderStatus (untrusted input)', () => {
  it.each(STATUSES_FROM_BRIEF)('accepts %s', (s) => {
    expect(isOrderStatus(s)).toBe(true);
  });

  it.each([
    'Created',
    'SHIPPED',
    ' picked',
    '',
    'lost',
    // inherited object keys: a naive `value in TRANSITIONS` check would accept these
    'toString',
    '__proto__',
    'constructor',
    'hasOwnProperty',
  ])('rejects the string %j', (s) => {
    expect(isOrderStatus(s)).toBe(false);
  });

  it.each([null, undefined, 1, true, {}, ['created']])('rejects the non-string %j', (v) => {
    expect(isOrderStatus(v)).toBe(false);
  });
});

describe('runtime safety', () => {
  it('returns "nothing allowed" instead of crashing on a bad status from plain JS', () => {
    // A cast simulates an unchecked value reaching the function at runtime.
    expect(allowedNextStatuses('toString' as OrderStatus)).toEqual([]);
    expect(allowedNextStatuses('__proto__' as OrderStatus)).toEqual([]);
    expect(canTransition('constructor' as OrderStatus, 'created')).toBe(false);
  });

  it('does not let callers modify the rules', () => {
    const next = allowedNextStatuses('packed') as OrderStatus[];
    expect(() => next.push('cancelled')).toThrow(TypeError);
    expect(canTransition('packed', 'cancelled')).toBe(false);
  });
});
