import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { FeedbackService } from '../application/feedback.service.js';
import type { LoyaltyService } from '../application/loyalty.service.js';
import type { PromotionsService } from '../application/promotions.service.js';

export const GROWTH_QUEUE = 'growth.events';
export const GROWTH_BINDINGS = ['order.collected', 'order.cancelled', 'order.created'];

/** Adds a stamp for each collected order, takes it back when the order is cancelled and counts the promo code of a created order, once per event. A collected order can also be rated. */
export function consumeOrders(deps: {
  broker: Broker;
  pool: DbPool;
  loyalty: LoyaltyService;
  promotions: PromotionsService;
  feedback: FeedbackService;
  onError: (error: unknown) => void;
}): Promise<Consumer> {
  return consume({
    broker: deps.broker,
    pool: deps.pool,
    queue: GROWTH_QUEUE,
    bindings: GROWTH_BINDINGS,
    handler: async (event, tx) => {
      const data = event.data as {
        order_id: string;
        number: number;
        tracking_token_hash?: string;
        customer_id?: string | null;
        promotion_id?: string | null;
        discount_cents?: number;
      };
      if (event.type === 'order.created') {
        await deps.feedback.onOrderCreated(tx, event.venue_id, {
          order_id: data.order_id,
          number: data.number,
          tracking_token_hash: data.tracking_token_hash ?? null,
          customer_id: data.customer_id ?? null,
        });
        return deps.promotions.onOrderCreated(tx, {
          order_id: data.order_id,
          customer_id: data.customer_id ?? null,
          promotion_id: data.promotion_id ?? null,
          discount_cents: data.discount_cents ?? 0,
        });
      }
      if (event.type === 'order.collected') {
        await deps.feedback.onOrderCollected(tx, event.venue_id, { order_id: data.order_id });
        return deps.loyalty.onCollected(tx, event.venue_id, {
          order_id: data.order_id,
          customer_id: data.customer_id ?? null,
        });
      }
      return deps.loyalty.onCancelled(tx, event.venue_id, { order_id: data.order_id });
    },
    onError: deps.onError,
  });
}
