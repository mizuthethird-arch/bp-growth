import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { priceCode, type Refusal } from '../domain/discount.js';
import {
  addRedemption,
  findPromotion,
  insertPromotion,
  listPromotions,
  usageOf,
  type Promotion,
  type PromotionInput,
} from '../infrastructure/promotions.repository.js';

export interface PromoDiscount {
  promotion_id: string;
  code: string;
  discount_cents: number;
  total_cents: number;
}

export interface PromotionsService {
  /** The codes of the venue with their uses, newest first. */
  list(venueId: string): Promise<Promotion[]>;
  create(venueId: string, input: PromotionInput): Promise<Promotion | 'code_taken'>;
  /** Prices a code for a basket; customerId turns on the per-customer limit. */
  evaluate(
    venueId: string,
    input: { code: string; subtotal_cents: number; customer_id: string | null },
  ): Promise<PromoDiscount | Refusal>;
  /** Counts the redemption of an order that used a code, once per order. */
  onOrderCreated(
    tx: PoolConnection,
    data: { order_id: string; customer_id: string | null; promotion_id: string | null; discount_cents: number },
  ): Promise<void>;
}

/** Promo codes of the venue: creating them, pricing a basket with one and counting each redemption. */
export function createPromotionsService(deps: { pool: DbPool; now?: () => Date }): PromotionsService {
  const now = deps.now ?? ((): Date => new Date());

  return {
    list: (venueId) => listPromotions(deps.pool, venueId),

    async create(venueId, input) {
      return (await insertPromotion(deps.pool, venueId, { ...input, code: input.code.toUpperCase() })) ?? 'code_taken';
    },

    async evaluate(venueId, input) {
      const promotion = await findPromotion(deps.pool, venueId, input.code.trim().toUpperCase());
      if (promotion === null) return 'promo_invalid';
      const usage = await usageOf(deps.pool, promotion.id, input.customer_id);
      const priced = priceCode(promotion, input.subtotal_cents, now(), usage);
      if ('refusal' in priced) return priced.refusal;
      return {
        promotion_id: promotion.id,
        code: promotion.code,
        discount_cents: priced.discount_cents,
        total_cents: input.subtotal_cents - priced.discount_cents,
      };
    },

    async onOrderCreated(tx, data) {
      if (data.promotion_id === null) return;
      await addRedemption(tx, { ...data, promotion_id: data.promotion_id });
    },
  };
}
