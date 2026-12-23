import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import type { IsEnabled } from '../infrastructure/flags.js';
import type { AskForReview } from '../infrastructure/notify-client.js';
import {
  claimDueRequests,
  findRequest,
  lockRating,
  saveOutcome,
  savePendingRequest,
  wasAskedSince,
  type ReviewRequest,
  type ReviewStatus,
} from '../infrastructure/review-requests.repository.js';

const MINUTE_MS = 60_000;
const HOLD_MS = 2 * MINUTE_MS;
const RETRY_MINUTES = [1, 5, 30];
const ONCE_IN_MS = 90 * 24 * 60 * MINUTE_MS;
const TOP_RATING = 5;
const LOWEST_RATING = 4;
export const REVIEW_FLAG = 'growth.review_requests';

export type ReviewRefusal = 'not_found' | 'feature_disabled' | 'rating_too_low' | 'no_consent' | 'already_requested';

export interface ReviewRequestBody {
  feedback_id: string;
  status: ReviewStatus;
  sent_at: string | null;
}

export interface ReviewRequestsDeps {
  pool: DbPool;
  isEnabled: IsEnabled;
  ask: AskForReview;
  reviewUrl: string;
  now?: () => Date;
}

/** Asks customers with a good rating for a Google review: once every 90 days and only when they accept marketing. */
export function createReviewRequestsService(deps: ReviewRequestsDeps) {
  const { pool, isEnabled } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const inMs = (ms: number) => new Date(now().getTime() + ms);
  const wasAsked = (tx: PoolConnection, customerId: string) => wasAskedSince(tx, customerId, inMs(-ONCE_IN_MS));

  async function send(request: ReviewRequest): Promise<void> {
    const answer = await deps.ask(request.order_id, deps.reviewUrl);
    if (answer !== 'failed') {
      const sent_at = answer === 'sent' ? now() : null;
      return saveOutcome(pool, { ...request, status: answer, next_try_at: null, sent_at });
    }
    const wait = RETRY_MINUTES[request.failures];
    await saveOutcome(pool, {
      ...request,
      status: wait === undefined ? 'failed' : 'pending',
      failures: request.failures + 1,
      next_try_at: wait === undefined ? null : inMs(wait * MINUTE_MS),
    });
  }

  return {
    /** Queues the request of a top rating in the transaction that stores it. */
    async onRated(
      tx: PoolConnection,
      rated: { feedback_id: string; order_id: string; customer_id: string | null; rating: number },
    ): Promise<void> {
      const { feedback_id, order_id, customer_id, rating } = rated;
      if (rating < TOP_RATING || customer_id === null || !(await isEnabled(REVIEW_FLAG))) return;
      if (await wasAsked(tx, customer_id)) return;
      await savePendingRequest(tx, { feedback_id, order_id, customer_id, next_try_at: now(), created_at: now() });
    },

    /** Staff asks by hand for a rating of 4 or 5. */
    async sendNow(venueId: string, feedbackId: string): Promise<ReviewRequestBody | ReviewRefusal> {
      if (!(await isEnabled(REVIEW_FLAG))) return 'feature_disabled';
      const refusal = await withTransaction(pool, async (tx): Promise<ReviewRefusal | null> => {
        const rating = await lockRating(tx, venueId, feedbackId);
        if (rating === null) return 'not_found';
        if (rating.rating < LOWEST_RATING) return 'rating_too_low';
        const { order_id, customer_id } = rating;
        if (customer_id === null) return 'no_consent';
        if (await wasAsked(tx, customer_id)) return 'already_requested';
        await savePendingRequest(tx, {
          feedback_id: feedbackId,
          order_id,
          customer_id,
          next_try_at: inMs(HOLD_MS),
          created_at: now(),
        });
        return null;
      });
      if (refusal !== null) return refusal;
      await send(await findRequest(pool, feedbackId));
      const { status, sent_at } = await findRequest(pool, feedbackId);
      if (status === 'no_consent') return 'no_consent';
      return { feedback_id: feedbackId, status, sent_at: sent_at?.toISOString() ?? null };
    },

    /** Sends the requests that are due. While the feature is off they wait. */
    async sendDue(): Promise<void> {
      if (!(await isEnabled(REVIEW_FLAG))) return;
      const due = await withTransaction(pool, (tx) => claimDueRequests(tx, now(), inMs(HOLD_MS)));
      for (const request of due) await send(request);
    },
  };
}

export type ReviewRequestsService = ReturnType<typeof createReviewRequestsService>;
