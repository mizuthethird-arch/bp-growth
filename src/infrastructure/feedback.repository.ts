import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Db } from './loyalty.repository.js';
import type { ReviewStatus } from './review-requests.repository.js';

export interface Feedback {
  id: string;
  order_id: string;
  order_number: number;
  rating: number;
  comment: string | null;
  created_at: string;
}

/** A rating as the panel lists it, with the Google review asked after it. */
export interface ListedFeedback extends Feedback {
  review_request: ReviewStatus | null;
}

export interface RatedOrder {
  venue_id: string;
  order_number: number;
  customer_id: string | null;
  collected: boolean;
}

const toFeedback = (row: RowDataPacket): ListedFeedback => ({
  id: String(row['id']),
  order_id: String(row['order_id']),
  order_number: Number(row['order_number']),
  rating: Number(row['rating']),
  comment: row['comment'] as string | null,
  created_at: (row['created_at'] as Date).toISOString(),
  review_request: row['review_request'] as ReviewStatus | null,
});

export async function saveOrder(
  tx: PoolConnection,
  order: {
    order_id: string;
    venue_id: string;
    number: number;
    tracking_token_hash: string | null;
    customer_id: string | null;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO feedback_orders (order_id, venue_id, order_number, tracking_token_hash, customer_id) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE order_number = VALUES(order_number), tracking_token_hash = VALUES(tracking_token_hash),
       customer_id = VALUES(customer_id)`,
    [order.order_id, order.venue_id, order.number, order.tracking_token_hash, order.customer_id],
  );
}

/** Opens the rating of an order, also when order.collected arrives before order.created. */
export async function markCollected(tx: PoolConnection, venueId: string, orderId: string): Promise<void> {
  await tx.query(
    `INSERT INTO feedback_orders (order_id, venue_id, collected_at) VALUES (?, ?, NOW(3))
     ON DUPLICATE KEY UPDATE collected_at = COALESCE(collected_at, VALUES(collected_at))`,
    [orderId, venueId],
  );
}

export async function findOrderByToken(db: Db, orderId: string, tokenHash: string): Promise<RatedOrder | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT venue_id, order_number, customer_id, collected_at FROM feedback_orders WHERE order_id = ? AND tracking_token_hash = ?',
    [orderId, tokenHash],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    venue_id: String(row['venue_id']),
    order_number: Number(row['order_number']),
    customer_id: row['customer_id'] as string | null,
    collected: row['collected_at'] !== null,
  };
}

/** Stores a rating. False when the order already has one. */
export async function insertFeedback(tx: PoolConnection, venueId: string, feedback: Feedback): Promise<boolean> {
  const [result] = await tx.query(
    `INSERT IGNORE INTO feedback (id, venue_id, order_id, order_number, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      feedback.id,
      venueId,
      feedback.order_id,
      feedback.order_number,
      feedback.rating,
      feedback.comment,
      new Date(feedback.created_at),
    ],
  );
  return (result as { affectedRows: number }).affectedRows === 1;
}

/** Ratings of a venue, newest first, after the rating with the id afterId when given. */
export async function listFeedback(
  db: Db,
  venueId: string,
  afterId: string | null,
  limit: number,
): Promise<ListedFeedback[]> {
  const after =
    afterId === null
      ? ''
      : 'AND (created_at, id) < (SELECT created_at, id FROM feedback WHERE venue_id = ? AND id = ?)';
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, order_id, order_number, rating, comment, created_at,
            (SELECT status FROM review_requests r WHERE r.feedback_id = feedback.id) AS review_request
     FROM feedback WHERE venue_id = ? ${after} ORDER BY created_at DESC, id DESC LIMIT ?`,
    [venueId, ...(afterId === null ? [] : [venueId, afterId]), limit],
  );
  return rows.map(toFeedback);
}
