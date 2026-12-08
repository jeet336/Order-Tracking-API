/**
 * Valid ship-to states: the 50 US states plus DC (USPS two-letter codes).
 * Territories (PR, GU, VI…) and military addresses (AA, AE, AP) are not
 * supported yet; adding them is a policy decision, made here in one place.
 */
// prettier-ignore
export const US_STATE_CODES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID',
  'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO',
  'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
] as const;

export type UsStateCode = (typeof US_STATE_CODES)[number];

/** Uppercases and trims, so " tx " and "TX" are the same state. */
export function normalizeStateCode(value: string): string {
  return value.trim().toUpperCase();
}

/** True only for an exact, already-normalized code ("TX", not "tx"). */
export function isUsStateCode(value: unknown): value is UsStateCode {
  return typeof value === 'string' && (US_STATE_CODES as readonly string[]).includes(value);
}
