import type { DbPool } from '@barpraza/service-kit';
import type { ResultSetHeader } from 'mysql2';

/** Clears the address and the message of the gift cards that expired or were used up more than the days ago. */
export async function forgetGiftMessages(pool: DbPool, days: number, now = new Date()): Promise<{ giftCards: number }> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE gift_cards SET recipient_email = NULL, message = ''
      WHERE paid_at IS NOT NULL
        AND (recipient_email IS NOT NULL OR message <> '')
        AND (expires_at < DATE_SUB(?, INTERVAL ? DAY)
             OR (balance_cents = 0
                 AND (SELECT MAX(created_at) FROM gift_card_movements WHERE gift_card_id = gift_cards.id)
                     < DATE_SUB(?, INTERVAL ? DAY)))`,
    [now, days, now, days],
  );
  return { giftCards: result.affectedRows };
}
