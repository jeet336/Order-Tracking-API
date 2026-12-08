import { describe, expect, it } from 'vitest';
import { isUsStateCode, normalizeStateCode, US_STATE_CODES } from '../../src/domain/usStates.js';

describe('US_STATE_CODES', () => {
  it('has the 50 states plus DC, with no duplicates', () => {
    expect(US_STATE_CODES).toHaveLength(51);
    expect(new Set(US_STATE_CODES).size).toBe(51);
    expect(US_STATE_CODES).toContain('DC');
  });

  it('only has codes the database accepts (orders_ship_to_state_format: ^[A-Z]{2}$)', () => {
    for (const code of US_STATE_CODES) expect(code).toMatch(/^[A-Z]{2}$/);
  });
});

describe('isUsStateCode', () => {
  it('accepts an exact code and rejects anything else', () => {
    expect(isUsStateCode('TX')).toBe(true);
    expect(isUsStateCode('tx')).toBe(false); // callers must normalize first
    expect(isUsStateCode('PR')).toBe(false);
    expect(isUsStateCode(42)).toBe(false);
  });
});

describe('normalizeStateCode', () => {
  it('trims and uppercases', () => {
    expect(normalizeStateCode('  ca\t')).toBe('CA');
  });
});
