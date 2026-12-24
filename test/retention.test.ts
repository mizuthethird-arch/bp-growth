import { randomBytes, randomUUID } from 'node:crypto';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { forgetGiftMessages } from '../src/application/retention.js';
import { VENUE_ID } from './helpers.js';

const DAYS = 30;
const NOW = new Date('2026-12-24T12:00:00.000Z');
const LIMIT = new Date('2026-11-24T12:00:00.000Z');
const JUST_OVER = new Date('2026-11-24T11:59:59.999Z');
const LONG_AGO = new Date('2026-01-10T12:00:00.000Z');
const LATER = new Date('2028-01-10T12:00:00.000Z');

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of ['gift_cards', 'gift_card_movements']) await db.pool.query(`DELETE FROM ${table}`);
});

/** A paid card with money left that has not expired, unless the test says something else. */
async function card(values: Record<string, unknown> = {}, movements: Date[] = []): Promise<string> {
  const id = randomUUID();
  await db.pool.query('INSERT INTO gift_cards SET ?', [
    {
      id,
      venue_id: VENUE_ID,
      request_hash: randomBytes(32).toString('hex'),
      code_hash: randomBytes(32).toString('hex'),
      last4: 'ABCD',
      amount_cents: 3000,
      balance_cents: 1200,
      recipient_email: 'ana@example.com',
      message: 'Felicidades',
      created_at: LONG_AGO,
      paid_at: LONG_AGO,
      expires_at: LATER,
      ...values,
    },
  ]);
  for (const created_at of movements) {
    await db.pool.query('INSERT INTO gift_card_movements SET ?', [
      { id: randomUUID(), gift_card_id: id, kind: 'redeem', amount_cents: -1000, created_at },
    ]);
  }
  return id;
}

async function read(id: string): Promise<RowDataPacket | undefined> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM gift_cards WHERE id = ?', [id]);
  return rows[0];
}

describe('forgetGiftMessages', () => {
  it.each([
    ['expired with money left', { expires_at: JUST_OVER }, []],
    ['expired and was used recently', { expires_at: JUST_OVER, balance_cents: 0 }, [LIMIT]],
    ['was used up', { balance_cents: 0 }, [LONG_AGO, JUST_OVER]],
  ])('clears the address and message of a card that %s, and nothing else', async (_case, values, movements) => {
    const id = await card(values, movements);
    const before = await read(id);
    expect(await forgetGiftMessages(db.pool, DAYS, NOW)).toEqual({ giftCards: 1 });
    expect(await read(id)).toEqual({ ...before, recipient_email: null, message: '' });
  });

  it.each([
    ['expired exactly at the limit', { expires_at: LIMIT }, []],
    ['has money left and has not expired', {}, [LONG_AGO]],
    ['was used up exactly at the limit', { balance_cents: 0 }, [LIMIT]],
    ['has an old use and a recent one', { balance_cents: 0 }, [LONG_AGO, NOW]],
    ['is not paid', { balance_cents: 0, paid_at: null, expires_at: null }, [LONG_AGO]],
  ])('leaves a card that %s', async (_case, values, movements) => {
    const id = await card(values, movements);
    const before = await read(id);
    expect(await forgetGiftMessages(db.pool, DAYS, NOW)).toEqual({ giftCards: 0 });
    expect(await read(id)).toEqual(before);
  });

  it('counts a card with only a message or only an address, and not one with neither', async () => {
    await card({ expires_at: JUST_OVER, recipient_email: null });
    await card({ expires_at: JUST_OVER, message: '' });
    await card({ expires_at: JUST_OVER, recipient_email: null, message: '' });
    expect(await forgetGiftMessages(db.pool, DAYS, NOW)).toEqual({ giftCards: 2 });
  });

  it('counts a card once when it is expired and used up, and 0 the second time', async () => {
    await card({ expires_at: JUST_OVER, balance_cents: 0 }, [LONG_AGO, JUST_OVER]);
    expect(await forgetGiftMessages(db.pool, DAYS, NOW)).toEqual({ giftCards: 1 });
    expect(await forgetGiftMessages(db.pool, DAYS, NOW)).toEqual({ giftCards: 0 });
  });

  it('uses the days it gets', async () => {
    await card({ expires_at: JUST_OVER });
    expect(await forgetGiftMessages(db.pool, DAYS + 1, NOW)).toEqual({ giftCards: 0 });
    expect(await forgetGiftMessages(db.pool, DAYS, NOW)).toEqual({ giftCards: 1 });
  });

  it('uses the time of the call by default', async () => {
    const kept = await card({ expires_at: new Date() });
    await card({ expires_at: new Date('2020-01-01T00:00:00.000Z') });
    expect(await forgetGiftMessages(db.pool, DAYS)).toEqual({ giftCards: 1 });
    expect((await read(kept))?.['message']).toBe('Felicidades');
  });
});
