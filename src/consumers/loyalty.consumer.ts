import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { LoyaltyService } from '../application/loyalty.service.js';

export const GROWTH_QUEUE = 'growth.events';
export const GROWTH_BINDINGS = ['order.collected', 'order.cancelled'];

/** Adds a stamp for each collected order and takes it back when the order is cancelled, once per event. */
export function consumeOrders(deps: {
  broker: Broker;
  pool: DbPool;
  loyalty: LoyaltyService;
  onError: (error: unknown) => void;
}): Promise<Consumer> {
  return consume({
    broker: deps.broker,
    pool: deps.pool,
    queue: GROWTH_QUEUE,
    bindings: GROWTH_BINDINGS,
    handler: (event, tx) => {
      const data = event.data as { order_id: string; customer_id?: string | null };
      if (event.type === 'order.collected') {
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
