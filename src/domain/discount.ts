export type Refusal = 'promo_invalid' | 'promo_expired' | 'promo_used_up' | 'promo_min_basket';

export interface PromotionRule {
  kind: 'percent' | 'fixed';
  value: number;
  min_basket_cents: number;
  starts_at: Date | null;
  ends_at: Date | null;
  max_redemptions: number | null;
  per_customer_limit: number | null;
  active: boolean;
}

export interface Usage {
  total: number;
  by_customer: number;
}

/** What a code takes off a basket, or why it is refused. A discount never goes under zero euros. */
export function priceCode(
  rule: PromotionRule | null,
  subtotalCents: number,
  now: Date,
  usage: Usage,
): { discount_cents: number } | { refusal: Refusal } {
  if (rule === null || !rule.active) return { refusal: 'promo_invalid' };
  if (rule.starts_at !== null && now < rule.starts_at) return { refusal: 'promo_invalid' };
  if (rule.ends_at !== null && now >= rule.ends_at) return { refusal: 'promo_expired' };
  if (rule.max_redemptions !== null && usage.total >= rule.max_redemptions) return { refusal: 'promo_used_up' };
  if (rule.per_customer_limit !== null && usage.by_customer >= rule.per_customer_limit) {
    return { refusal: 'promo_used_up' };
  }
  if (subtotalCents < rule.min_basket_cents) return { refusal: 'promo_min_basket' };
  const off = rule.kind === 'percent' ? Math.floor((subtotalCents * rule.value) / 100) : rule.value;
  return { discount_cents: Math.min(off, subtotalCents) };
}
