import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Db } from './loyalty.repository.js';

export type ReviewStatus = 'pending' | 'sent' | 'no_consent' | 'failed';

export interface ReviewRequest {
  feedback_id: string;
  order_id: string;
  customer_id: string;
  status: ReviewStatus;
  failures: number;
  next_try_at: Date | null;
  sent_at: Date | null;
}

export interface RatingToAsk {
  order_id: string;
  rating: number;
  customer_id: string | null;
}

/** Locks a rating with the customer of its order, so two people cannot ask for the same one at once. */
export async function lockRating(tx: PoolConnection, venueId: string, feedbackId: string): Promise<RatingToAsk | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT f.order_id, f.rating, o.customer_id FROM feedback f JOIN feedback_orders o ON o.order_id = f.order_id
      WHERE f.id = ? AND f.venue_id = ? FOR UPDATE`,
    [feedbackId, venueId],
  );
  return (rows[0] as RatingToAsk | undefined) ?? null;
}

/** True when the customer has a request that was sent or is on its way since the date. */
export async function wasAskedSince(db: Db, customerId: string, since: Date): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT 1 FROM review_requests WHERE customer_id = ? AND status IN ('pending', 'sent') AND created_at > ? LIMIT 1",
    [customerId, since],
  );
  return rows.length > 0;
}

export async function savePendingRequest(
  tx: PoolConnection,
  request: { feedback_id: string; order_id: string; customer_id: string; next_try_at: Date; created_at: Date },
): Promise<void> {
  await tx.query(
    `REPLACE INTO review_requests (feedback_id, order_id, customer_id, status, next_try_at, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
    [request.feedback_id, request.order_id, request.customer_id, request.next_try_at, request.created_at],
  );
}

export async function findRequest(db: Db, feedbackId: string): Promise<ReviewRequest> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM review_requests WHERE feedback_id = ?', [feedbackId]);
  return rows[0] as ReviewRequest;
}

/** Takes up to 20 due requests and holds them until the given time, so they are not sent twice. */
export async function claimDueRequests(tx: PoolConnection, now: Date, heldUntil: Date): Promise<ReviewRequest[]> {
  const [rows] = await tx.query<RowDataPacket[]>(
    "SELECT * FROM review_requests WHERE status = 'pending' AND next_try_at <= ? LIMIT 20 FOR UPDATE SKIP LOCKED",
    [now],
  );
  const due = rows as ReviewRequest[];
  if (due.length > 0) {
    await tx.query('UPDATE review_requests SET next_try_at = ? WHERE feedback_id IN (?)', [
      heldUntil,
      due.map((request) => request.feedback_id),
    ]);
  }
  return due;
}

export async function saveOutcome(db: Db, request: ReviewRequest): Promise<void> {
  await db.query(
    'UPDATE review_requests SET status = ?, failures = ?, next_try_at = ?, sent_at = ? WHERE feedback_id = ?',
    [request.status, request.failures, request.next_try_at, request.sent_at, request.feedback_id],
  );
}
