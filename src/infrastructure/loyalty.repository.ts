import { randomUUID } from 'node:crypto';
import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export type Db = DbPool | PoolConnection;

export interface Program {
  stamps_required: number;
  reward_label: string;
  active: boolean;
}

export interface Card {
  id: string;
  venue_id: string;
  customer_id: string;
  stamps: number;
  rewards_available: number;
}

const DEFAULT_PROGRAM: Program = { stamps_required: 10, reward_label: 'Una ración gratis', active: true };

const toCard = (row: RowDataPacket): Card => ({
  id: String(row['id']),
  venue_id: String(row['venue_id']),
  customer_id: String(row['customer_id']),
  stamps: Number(row['stamps']),
  rewards_available: Number(row['rewards_available']),
});

/** The program of the venue, or the default one (10 stamps, one ración) when the venue never saved one. */
export async function readProgram(db: Db, venueId: string): Promise<Program> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT stamps_required, reward_label, active FROM loyalty_programs WHERE venue_id = ?',
    [venueId],
  );
  const row = rows[0];
  if (row === undefined) return DEFAULT_PROGRAM;
  return {
    stamps_required: Number(row['stamps_required']),
    reward_label: String(row['reward_label']),
    active: row['active'] === 1,
  };
}

export async function saveProgram(db: Db, venueId: string, program: Program): Promise<void> {
  await db.query(
    `INSERT INTO loyalty_programs (venue_id, stamps_required, reward_label, active) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE stamps_required = VALUES(stamps_required), reward_label = VALUES(reward_label), active = VALUES(active)`,
    [venueId, program.stamps_required, program.reward_label, program.active],
  );
}

export async function cardOfCustomer(db: Db, venueId: string, customerId: string): Promise<Card | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM loyalty_cards WHERE venue_id = ? AND customer_id = ?', [
    venueId,
    customerId,
  ]);
  return rows[0] === undefined ? null : toCard(rows[0]);
}

/** Locks the card of a customer, creating an empty one first when there is none. */
export async function lockCardOfCustomer(tx: PoolConnection, venueId: string, customerId: string): Promise<Card> {
  await tx.query('INSERT IGNORE INTO loyalty_cards (id, venue_id, customer_id) VALUES (?, ?, ?)', [
    randomUUID(),
    venueId,
    customerId,
  ]);
  const [rows] = await tx.query<RowDataPacket[]>(
    'SELECT * FROM loyalty_cards WHERE venue_id = ? AND customer_id = ? FOR UPDATE',
    [venueId, customerId],
  );
  return toCard(rows[0] as RowDataPacket);
}

export async function lockCard(tx: PoolConnection, venueId: string, cardId: string): Promise<Card | null> {
  const [rows] = await tx.query<RowDataPacket[]>('SELECT * FROM loyalty_cards WHERE venue_id = ? AND id = ? FOR UPDATE', [
    venueId,
    cardId,
  ]);
  return rows[0] === undefined ? null : toCard(rows[0]);
}

export async function saveBalance(
  tx: PoolConnection,
  cardId: string,
  balance: { stamps: number; rewards_available: number },
): Promise<void> {
  await tx.query('UPDATE loyalty_cards SET stamps = ?, rewards_available = ? WHERE id = ?', [
    balance.stamps,
    balance.rewards_available,
    cardId,
  ]);
}

/** Writes a ledger line. False when the order already has a line of this kind, so the change is a repeat. */
export async function addLedgerLine(
  tx: PoolConnection,
  line: { card_id: string; order_id: string | null; kind: 'stamp' | 'reversal' | 'redeem'; staff_id: string | null },
): Promise<boolean> {
  const [result] = await tx.query(
    'INSERT IGNORE INTO loyalty_ledger (id, card_id, order_id, kind, staff_id) VALUES (?, ?, ?, ?, ?)',
    [randomUUID(), line.card_id, line.order_id, line.kind, line.staff_id],
  );
  return (result as { affectedRows: number }).affectedRows === 1;
}

/** The card that got the stamp of an order, when one did. */
export async function cardOfStampedOrder(tx: PoolConnection, orderId: string): Promise<string | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    "SELECT card_id FROM loyalty_ledger WHERE order_id = ? AND kind = 'stamp'",
    [orderId],
  );
  return rows[0] === undefined ? null : String(rows[0]['card_id']);
}
