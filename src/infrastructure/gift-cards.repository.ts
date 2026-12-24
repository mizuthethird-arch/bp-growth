import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Db } from './loyalty.repository.js';

export interface GiftCardRow {
  id: string;
  venue_id: string;
  last4: string;
  amount_cents: number;
  balance_cents: number;
  recipient_email: string | null;
  message: string;
  locale: 'es' | 'gl';
  paid_at: Date | null;
  expires_at: Date | null;
  mail_failures: number;
}

export interface RedemptionRow {
  id: string;
  gift_card_id: string;
  order_id: string;
  amount_cents: number;
  left_to_pay_cents: number | null;
  busy_until: Date;
}

export interface Movement {
  id: string;
  gift_card_id: string;
  kind: 'issue' | 'redeem' | 'refund';
  amount_cents: number;
  order_id: string | null;
  created_at: Date;
}

async function first<T>(db: Db, sql: string, values: unknown[]): Promise<T | null> {
  const [rows] = await db.query<RowDataPacket[]>(sql, values);
  return (rows[0] as T | undefined) ?? null;
}

async function all<T>(db: Db, sql: string, values: unknown[]): Promise<T[]> {
  const [rows] = await db.query<RowDataPacket[]>(sql, values);
  return rows as T[];
}

/** Stores a card that waits for its payment. A repeated request keeps the card it already has. */
export async function saveCard(
  db: Db,
  card: Pick<GiftCardRow, 'id' | 'venue_id' | 'last4' | 'amount_cents' | 'recipient_email' | 'message' | 'locale'> & {
    request_hash: string;
    code_hash: string;
    created_at: Date;
  },
): Promise<GiftCardRow> {
  await db.query('INSERT IGNORE INTO gift_cards SET ?', [card]);
  return (await first<GiftCardRow>(db, 'SELECT * FROM gift_cards WHERE request_hash = ?', [
    card.request_hash,
  ])) as GiftCardRow;
}

export const deleteUnpaidCard = (db: Db, id: string) =>
  db.query('DELETE FROM gift_cards WHERE id = ? AND paid_at IS NULL', [id]);

export const findCard = (db: Db, id: string) => first<GiftCardRow>(db, 'SELECT * FROM gift_cards WHERE id = ?', [id]);

export const lockCard = (tx: PoolConnection, id: string) =>
  first<GiftCardRow>(tx, 'SELECT * FROM gift_cards WHERE id = ? FOR UPDATE', [id]);

export const findCardByCode = (db: Db, venueId: string, codeHash: string) =>
  first<GiftCardRow>(db, 'SELECT * FROM gift_cards WHERE code_hash = ? AND venue_id = ?', [codeHash, venueId]);

export const activateCard = (tx: PoolConnection, id: string, paidAt: Date, expiresAt: Date) =>
  tx.query(
    `UPDATE gift_cards SET balance_cents = amount_cents, paid_at = ?, expires_at = ?,
       mail_next_at = IF(recipient_email IS NULL, NULL, ?) WHERE id = ?`,
    [paidAt, expiresAt, paidAt, id],
  );

export const addToBalance = (tx: PoolConnection, id: string, cents: number) =>
  tx.query('UPDATE gift_cards SET balance_cents = balance_cents + ? WHERE id = ?', [cents, id]);

/** Stores a movement once. False when it was already there. */
export async function saveMovement(tx: PoolConnection, movement: Movement): Promise<boolean> {
  const [result] = await tx.query<ResultSetHeader>('INSERT IGNORE INTO gift_card_movements SET ?', [movement]);
  return result.affectedRows === 1;
}

export const listMovements = (db: Db, cardId: string) =>
  all<Movement>(
    db,
    'SELECT id, kind, amount_cents, order_id, created_at FROM gift_card_movements WHERE gift_card_id = ? ORDER BY created_at, id',
    [cardId],
  );

export const findRedemption = (db: Db, cardId: string, orderId: string) =>
  first<RedemptionRow>(db, 'SELECT * FROM gift_card_redemptions WHERE gift_card_id = ? AND order_id = ?', [
    cardId,
    orderId,
  ]);

export const findRedemptionById = (db: Db, id: string) =>
  first<RedemptionRow>(db, 'SELECT * FROM gift_card_redemptions WHERE id = ?', [id]);

export const saveRedemption = (tx: PoolConnection, redemption: RedemptionRow & { created_at: Date }) =>
  tx.query('INSERT INTO gift_card_redemptions SET ?', [redemption]);

export const finishRedemption = (tx: PoolConnection, id: string, amountCents: number, leftToPayCents: number) =>
  tx.query('UPDATE gift_card_redemptions SET amount_cents = ?, left_to_pay_cents = ? WHERE id = ?', [
    amountCents,
    leftToPayCents,
    id,
  ]);

export const deleteRedemption = (tx: PoolConnection, id: string) =>
  tx.query('DELETE FROM gift_card_redemptions WHERE id = ?', [id]);

export const setBusyUntil = (db: Db, id: string, until: Date) =>
  db.query('UPDATE gift_card_redemptions SET busy_until = ? WHERE id = ?', [until, id]);

export const listOpenRedemptions = (db: Db, now: Date) =>
  all<RedemptionRow>(
    db,
    'SELECT * FROM gift_card_redemptions WHERE left_to_pay_cents IS NULL AND busy_until <= ? LIMIT 20',
    [now],
  );

/** Takes up to 20 cards whose mail is due and holds them until the given time, so they are not sent twice. */
export async function claimDueMails(tx: PoolConnection, now: Date, heldUntil: Date): Promise<GiftCardRow[]> {
  const due = await all<GiftCardRow>(
    tx,
    'SELECT * FROM gift_cards WHERE mail_next_at <= ? LIMIT 20 FOR UPDATE SKIP LOCKED',
    [now],
  );
  for (const { id } of due) await saveMail(tx, id, 0, heldUntil);
  return due;
}

export const saveMail = (db: Db, id: string, newFailures: number, nextAt: Date | null) =>
  db.query('UPDATE gift_cards SET mail_failures = mail_failures + ?, mail_next_at = ? WHERE id = ?', [
    newFailures,
    nextAt,
    id,
  ]);

/** Deletes the cards nobody paid, and the address and message of the expired ones. */
export async function forget(db: Db, unpaidSince: Date, now: Date): Promise<void> {
  await db.query('DELETE FROM gift_cards WHERE paid_at IS NULL AND created_at < ?', [unpaidSince]);
  await db.query(
    "UPDATE gift_cards SET recipient_email = NULL, message = '' WHERE expires_at < ? AND recipient_email IS NOT NULL",
    [now],
  );
}

export interface Total {
  count: number;
  amount_cents: number;
}

export async function readBoard(db: Db, venueId: string, now: Date, monthStart: Date) {
  const total = async (sql: string, values: unknown[]): Promise<Total> => {
    const row = await first<RowDataPacket>(db, sql, values);
    return { count: Number(row?.['n']), amount_cents: Number(row?.['cents']) };
  };
  const [live, sold, redeemed, cards, uses] = await Promise.all([
    total(
      'SELECT COUNT(*) AS n, COALESCE(SUM(balance_cents), 0) AS cents FROM gift_cards WHERE venue_id = ? AND expires_at > ?',
      [venueId, now],
    ),
    total(
      'SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM gift_cards WHERE venue_id = ? AND paid_at >= ?',
      [venueId, monthStart],
    ),
    total(
      `SELECT COUNT(*) AS n, COALESCE(SUM(r.amount_cents), 0) AS cents FROM gift_card_redemptions r
         JOIN gift_cards g ON g.id = r.gift_card_id
        WHERE g.venue_id = ? AND r.created_at >= ? AND r.left_to_pay_cents IS NOT NULL`,
      [venueId, monthStart],
    ),
    all<GiftCardRow>(
      db,
      'SELECT * FROM gift_cards WHERE venue_id = ? AND paid_at IS NOT NULL ORDER BY paid_at DESC, id LIMIT 200',
      [venueId],
    ),
    all<{ id: string; last4: string; order_id: string; amount_cents: number; created_at: Date }>(
      db,
      `SELECT r.id, g.last4, r.order_id, r.amount_cents, r.created_at FROM gift_card_redemptions r
         JOIN gift_cards g ON g.id = r.gift_card_id
        WHERE g.venue_id = ? AND r.left_to_pay_cents IS NOT NULL ORDER BY r.created_at DESC, r.id LIMIT 20`,
      [venueId],
    ),
  ]);
  return { live_balance_cents: live.amount_cents, sold, redeemed, cards, uses };
}
