import { describe, expect, it } from 'vitest';
import { priceCode, type PromotionRule } from '../../src/domain/discount.js';

const NOW = new Date('2026-12-21T12:00:00Z');
const NONE = { total: 0, by_customer: 0 };
const rule = (change: Partial<PromotionRule> = {}): PromotionRule => ({
  kind: 'percent',
  value: 10,
  min_basket_cents: 0,
  starts_at: null,
  ends_at: null,
  max_redemptions: null,
  per_customer_limit: null,
  active: true,
  ...change,
});

describe('priceCode', () => {
  it('takes a percent off and rounds the cents down', () => {
    expect(priceCode(rule(), 1999, NOW, NONE)).toEqual({ discount_cents: 199 });
  });

  it('takes a fixed amount off', () => {
    expect(priceCode(rule({ kind: 'fixed', value: 250 }), 1000, NOW, NONE)).toEqual({ discount_cents: 250 });
  });

  it('never takes off more than the basket', () => {
    expect(priceCode(rule({ kind: 'fixed', value: 900 }), 500, NOW, NONE)).toEqual({ discount_cents: 500 });
    expect(priceCode(rule({ value: 100 }), 500, NOW, NONE)).toEqual({ discount_cents: 500 });
  });

  it('refuses an unknown or switched off code', () => {
    expect(priceCode(null, 1000, NOW, NONE)).toEqual({ refusal: 'promo_invalid' });
    expect(priceCode(rule({ active: false }), 1000, NOW, NONE)).toEqual({ refusal: 'promo_invalid' });
  });

  it('refuses a code before its start and after its end', () => {
    expect(priceCode(rule({ starts_at: new Date('2026-12-22T00:00:00Z') }), 1000, NOW, NONE)).toEqual({
      refusal: 'promo_invalid',
    });
    expect(priceCode(rule({ ends_at: new Date('2026-12-21T12:00:00Z') }), 1000, NOW, NONE)).toEqual({
      refusal: 'promo_expired',
    });
    expect(priceCode(rule({ ends_at: new Date('2026-12-21T12:00:01Z') }), 1000, NOW, NONE)).toEqual({
      discount_cents: 100,
    });
  });

  it('refuses a code used up in total or by this customer', () => {
    expect(priceCode(rule({ max_redemptions: 5 }), 1000, NOW, { total: 5, by_customer: 0 })).toEqual({
      refusal: 'promo_used_up',
    });
    expect(priceCode(rule({ max_redemptions: 5 }), 1000, NOW, { total: 4, by_customer: 0 })).toEqual({
      discount_cents: 100,
    });
    expect(priceCode(rule({ per_customer_limit: 1 }), 1000, NOW, { total: 3, by_customer: 1 })).toEqual({
      refusal: 'promo_used_up',
    });
  });

  it('refuses a basket under the minimum and accepts one exactly at it', () => {
    expect(priceCode(rule({ min_basket_cents: 1500 }), 1499, NOW, NONE)).toEqual({ refusal: 'promo_min_basket' });
    expect(priceCode(rule({ min_basket_cents: 1500 }), 1500, NOW, NONE)).toEqual({ discount_cents: 150 });
  });
});
