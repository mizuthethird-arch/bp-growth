import { createHash, randomUUID } from 'node:crypto';
import { createOutbox, withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import type { ReviewRequestsService } from './review-requests.service.js';
import {
  findOrderByToken,
  insertFeedback,
  listFeedback,
  markCollected,
  saveOrder,
  type Feedback,
  type ListedFeedback,
} from '../infrastructure/feedback.repository.js';

export interface FeedbackPage {
  items: ListedFeedback[];
  next_cursor: string | null;
}

export interface FeedbackService {
  onOrderCreated(
    tx: PoolConnection,
    venueId: string,
    data: { order_id: string; number: number; tracking_token_hash: string | null; customer_id: string | null },
  ): Promise<void>;
  onOrderCollected(tx: PoolConnection, venueId: string, data: { order_id: string }): Promise<void>;
  /** Stores the one rating of a collected order, proved with its tracking token. */
  rate(
    orderId: string,
    token: string,
    input: { rating: number; comment: string | null },
  ): Promise<Feedback | 'not_found' | 'not_collected' | 'already_rated'>;
  /** One page of ratings, newest first. The cursor is the id of the last rating of the page before. */
  list(venueId: string, page: { cursor: string | null; limit: number }): Promise<FeedbackPage>;
}

/** Ratings customers give after pickup. */
export function createFeedbackService(deps: {
  pool: DbPool;
  reviewRequests: Pick<ReviewRequestsService, 'onRated'>;
}): FeedbackService {
  const { pool } = deps;

  return {
    onOrderCreated: (tx, venueId, data) => saveOrder(tx, { ...data, venue_id: venueId }),

    onOrderCollected: (tx, venueId, data) => markCollected(tx, venueId, data.order_id),

    async rate(orderId, token, input) {
      const order = await findOrderByToken(pool, orderId, createHash('sha256').update(token).digest('hex'));
      if (order === null) return 'not_found';
      if (!order.collected) return 'not_collected';
      const feedback: Feedback = {
        id: randomUUID(),
        order_id: orderId,
        order_number: order.order_number,
        rating: input.rating,
        comment: input.comment,
        created_at: new Date().toISOString(),
      };
      return withTransaction(pool, async (tx) => {
        if (!(await insertFeedback(tx, order.venue_id, feedback))) return 'already_rated';
        await createOutbox({ producer: 'growth', venueId: order.venue_id }).enqueue(tx, 'feedback.received', {
          feedback_id: feedback.id,
          order_id: orderId,
          number: feedback.order_number,
          rating: feedback.rating,
        });
        await deps.reviewRequests.onRated(tx, {
          feedback_id: feedback.id,
          order_id: orderId,
          customer_id: order.customer_id,
          rating: feedback.rating,
        });
        return feedback;
      });
    },

    async list(venueId, page) {
      const found = await listFeedback(pool, venueId, page.cursor, page.limit + 1);
      const items = found.slice(0, page.limit);
      return { items, next_cursor: found.length > page.limit ? String(items.at(-1)?.id) : null };
    },
  };
}
