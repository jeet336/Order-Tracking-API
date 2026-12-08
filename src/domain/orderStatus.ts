/**
 * The order status state machine. Pure: no database, no HTTP, no clock.
 *
 *   created → allocated → picked → packed → shipped → delivered
 *      ↘          ↘          ↘
 *       cancelled  cancelled  cancelled
 *
 * Must match the order_status domain in the database (a test checks this).
 */

/** Every status, in lifecycle order. The type `OrderStatus` is derived from this list. */
export const ORDER_STATUSES = [
  'created',
  'allocated',
  'picked',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The status every new order starts in. Nothing can transition into it. */
export const INITIAL_STATUS: OrderStatus = 'created';

/**
 * The whole state machine as data: status → statuses it may move to.
 * `Record<OrderStatus, ...>` means adding a status to ORDER_STATUSES is a
 * compile error until its transitions are defined here.
 * Frozen so no caller can modify the rules at runtime.
 */
const TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = Object.freeze({
  created: Object.freeze(['allocated', 'cancelled'] as const),
  allocated: Object.freeze(['picked', 'cancelled'] as const),
  picked: Object.freeze(['packed', 'cancelled'] as const),
  packed: Object.freeze(['shipped'] as const),
  shipped: Object.freeze(['delivered'] as const),
  delivered: Object.freeze([] as const),
  cancelled: Object.freeze([] as const),
});

/**
 * Type guard for untrusted input (JSON bodies, query strings, DB rows).
 * Uses the list, not `value in TRANSITIONS`, which would wrongly accept
 * inherited object keys like "toString" or "__proto__".
 */
export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && (ORDER_STATUSES as readonly string[]).includes(value);
}

/** Statuses an order in `from` may move to next (empty for final statuses). */
export function allowedNextStatuses(from: OrderStatus): readonly OrderStatus[] {
  // Guard: callers in plain JS (or a bad cast) could pass anything at runtime.
  return isOrderStatus(from) ? TRANSITIONS[from] : [];
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return allowedNextStatuses(from).includes(to);
}

/** A final status: delivered or cancelled. */
export function isTerminal(status: OrderStatus): boolean {
  return allowedNextStatuses(status).length === 0;
}

/**
 * Thrown when a transition breaks the rules. A domain error, not an HTTP one:
 * the API layer decides it means 409 Conflict.
 */
export class InvalidTransitionError extends Error {
  readonly from: OrderStatus;
  readonly to: OrderStatus;
  readonly allowed: readonly OrderStatus[];

  constructor(from: OrderStatus, to: OrderStatus) {
    const allowed = allowedNextStatuses(from);
    const next = allowed.length > 0 ? allowed.join(', ') : `none ('${from}' is a final status)`;
    super(`Cannot transition order from '${from}' to '${to}'. Allowed next statuses: ${next}.`);
    this.name = 'InvalidTransitionError';
    this.from = from;
    this.to = to;
    this.allowed = allowed;
  }
}

/** Throws InvalidTransitionError unless `from → to` is allowed. */
export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
