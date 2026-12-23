import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { PromotionRule, Usage } from '../domain/discount.js';
import type { Db } from './loyalty.repository.js';

export interface PromotionInput {
  code: string;
  kind: 'percent' | 'fixed';
  value: number;
  min_basket_cents: number;
  starts_at: string | null;
  ends_at: string | null;
  max_redemptions: number | null;
  per_customer_limit: number | null;
}

export interface Promotion extends PromotionInput {
  id: string;
  redemptions: number;
}

export interface StoredPromotion extends PromotionRule {
  id: string;
  code: string;
}

const DUPLICATE_ENTRY = 1062;

const toDate = (value: unknown): Date | null => (value === null ? null : new Date(String(value)));

const toLimit = (value: unknown): number | null => (value === null ? null : Number(value));
const toKind = (value: unknown): 'percent' | 'fixed' => (value === 'fixed' ? 'fixed' : 'percent');

/** The newest 200 codes of the venue, with how many times each was used. */
export async function listPromotions(db: Db, venueId: string): Promise<Promotion[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT p.id, p.code, p.kind, p.value, p.min_basket_cents, p.starts_at, p.ends_at, p.max_redemptions,
            p.per_customer_limit, (SELECT COUNT(*) FROM promotion_redemptions r WHERE r.promotion_id = p.id) AS redemptions
     FROM promotions p WHERE p.venue_id = ? ORDER BY p.created_at DESC, p.code LIMIT 200`,
    [venueId],
  );
  return rows.map((row) => ({
    id: String(row['id']),
    code: String(row['code']),
    kind: toKind(row['kind']),
    value: Number(row['value']),
    min_basket_cents: Number(row['min_basket_cents']),
    starts_at: toDate(row['starts_at'])?.toISOString() ?? null,
    ends_at: toDate(row['ends_at'])?.toISOString() ?? null,
    max_redemptions: toLimit(row['max_redemptions']),
    per_customer_limit: toLimit(row['per_customer_limit']),
    redemptions: Number(row['redemptions']),
  }));
}

/** Saves a promo code of the venue; null when the code already exists. */
export async function insertPromotion(db: Db, venueId: string, input: PromotionInput): Promise<Promotion | null> {
  const id = randomUUID();
  try {
    await db.query(
      `INSERT INTO promotions (id, venue_id, code, kind, value, min_basket_cents, starts_at, ends_at, max_redemptions, per_customer_limit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        venueId,
        input.code,
        input.kind,
        input.value,
        input.min_basket_cents,
        input.starts_at === null ? null : new Date(input.starts_at),
        input.ends_at === null ? null : new Date(input.ends_at),
        input.max_redemptions,
        input.per_customer_limit,
      ],
    );
  } catch (error) {
    if ((error as { errno?: number }).errno === DUPLICATE_ENTRY) return null;
    throw error;
  }
  return { ...input, id, redemptions: 0 };
}

export async function findPromotion(db: Db, venueId: string, code: string): Promise<StoredPromotion | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, code, kind, value, min_basket_cents, starts_at, ends_at, max_redemptions, per_customer_limit, active
     FROM promotions WHERE venue_id = ? AND code = ?`,
    [venueId, code],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: String(row['id']),
    code: String(row['code']),
    kind: toKind(row['kind']),
    value: Number(row['value']),
    min_basket_cents: Number(row['min_basket_cents']),
    starts_at: toDate(row['starts_at']),
    ends_at: toDate(row['ends_at']),
    max_redemptions: toLimit(row['max_redemptions']),
    per_customer_limit: toLimit(row['per_customer_limit']),
    active: row['active'] === 1,
  };
}

/** How many times the code was used in total and by one customer (0 for a guest). */
export async function usageOf(db: Db, promotionId: string, customerId: string | null): Promise<Usage> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(customer_id = ?), 0) AS by_customer
     FROM promotion_redemptions WHERE promotion_id = ?`,
    [customerId, promotionId],
  );
  return { total: Number(rows[0]?.['total'] ?? 0), by_customer: Number(rows[0]?.['by_customer'] ?? 0) };
}

/** Counts the redemption of an order once; an unknown promotion is skipped. */
export async function addRedemption(
  tx: PoolConnection,
  data: { promotion_id: string; order_id: string; customer_id: string | null; discount_cents: number },
): Promise<void> {
  await tx.query(
    `INSERT IGNORE INTO promotion_redemptions (id, promotion_id, order_id, customer_id, discount_cents)
     SELECT ?, id, ?, ?, ? FROM promotions WHERE id = ?`,
    [randomUUID(), data.order_id, data.customer_id, data.discount_cents, data.promotion_id],
  );
}
