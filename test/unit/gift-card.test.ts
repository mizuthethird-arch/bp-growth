import { describe, expect, it } from 'vitest';
import { codeOf, expiryOf, hashOfCode, startOfMonth, statusOf } from '../../src/domain/gift-card.js';

const NOW = new Date('2026-12-24T12:00:00Z');

describe('the code of a gift card', () => {
  it('is the same for the same card and secret, and different for any other', () => {
    const code = codeOf('secret', 'card-1');
    expect(code).toMatch(/^BPRZ(-[A-HJ-NP-Z2-9]{4}){4}$/);
    expect(codeOf('secret', 'card-1')).toBe(code);
    expect(codeOf('secret', 'card-2')).not.toBe(code);
    expect(codeOf('other', 'card-1')).not.toBe(code);
  });

  it('is read without spaces, dashes or case', () => {
    expect(hashOfCode(' bprz aaaa-bbbb cccc-dddd ')).toBe(hashOfCode('BPRZ-AAAA-BBBB-CCCC-DDDD'));
    expect(hashOfCode('BPRZ-AAAA-BBBB-CCCC-DDDE')).not.toBe(hashOfCode('BPRZ-AAAA-BBBB-CCCC-DDDD'));
  });
});

describe('the state of a gift card', () => {
  it('is valid for two years', () => {
    expect(expiryOf(NOW).toISOString()).toBe('2028-12-24T12:00:00.000Z');
  });

  it.each([
    ['pending', null, 0],
    ['active', new Date('2027-01-01'), 100],
    ['spent', new Date('2027-01-01'), 0],
    ['expired', NOW, 100],
  ])('is %s', (status, expires_at, balance_cents) => {
    expect(statusOf({ expires_at, balance_cents }, NOW)).toBe(status);
  });
});

it('starts the month at midnight in Madrid, in winter and in summer', () => {
  expect(startOfMonth(NOW).toISOString()).toBe('2026-11-30T23:00:00.000Z');
  expect(startOfMonth(new Date('2026-07-31T22:30:00Z')).toISOString()).toBe('2026-07-31T22:00:00.000Z');
});
