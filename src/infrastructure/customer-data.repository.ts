import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

/** The stamp card, the promo codes and the ratings of one customer. */
export async function readCustomerData(pool: DbPool, customerId: string): Promise<Record<string, RowDataPacket[]>> {
  const rows = async (sql: string) => (await pool.query<RowDataPacket[]>(sql, [customerId]))[0];
  return {
    loyalty_cards: await rows('SELECT stamps, rewards_available, created_at FROM loyalty_cards WHERE customer_id = ?'),
    loyalty_movements: await rows(
      `SELECT l.order_id, l.kind, l.created_at FROM loyalty_ledger l JOIN loyalty_cards c ON c.id = l.card_id
       WHERE c.customer_id = ? ORDER BY l.created_at`,
    ),
    promotions_used: await rows(
      `SELECT p.code, r.order_id, r.discount_cents, r.created_at FROM promotion_redemptions r
       JOIN promotions p ON p.id = r.promotion_id WHERE r.customer_id = ? ORDER BY r.created_at`,
    ),
    ratings: await rows(
      `SELECT f.order_id, f.rating, f.comment, f.created_at FROM feedback f
       JOIN feedback_orders o ON o.order_id = f.order_id WHERE o.customer_id = ? ORDER BY f.created_at`,
    ),
  };
}

/** Deletes the stamp card and the review requests of a customer. Ratings and used codes stay for the figures, without the comment or the customer. */
export async function eraseCustomerData(
  tx: PoolConnection,
  customerId: string | null,
  orderIds: string[],
): Promise<void> {
  for (const sql of [
    'DELETE l FROM loyalty_ledger l JOIN loyalty_cards c ON c.id = l.card_id WHERE c.customer_id = ?',
    'DELETE FROM loyalty_cards WHERE customer_id = ?',
    'DELETE FROM review_requests WHERE customer_id = ?',
    'UPDATE promotion_redemptions SET customer_id = NULL WHERE customer_id = ?',
  ]) {
    await tx.query(sql, [customerId]);
  }
  await tx.query(
    `UPDATE feedback_orders o LEFT JOIN feedback f ON f.order_id = o.order_id
     SET f.comment = NULL, o.customer_id = NULL, o.tracking_token_hash = NULL
     WHERE o.customer_id = ? OR o.order_id IN (?)`,
    [customerId, orderIds.length > 0 ? orderIds : ['']],
  );
}
