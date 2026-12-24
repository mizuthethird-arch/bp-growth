import { randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eraseCustomerData } from '../src/infrastructure/customer-data.repository.js';
import { startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';
const BEA = '55555555-5555-4555-8555-555555555552';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let app: ReturnType<typeof testApp>;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  app = testApp(identity, db.pool);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const insert = (table: string, row: object) => db.pool.query(`INSERT INTO ${table} SET ?`, [row]);

const read = async (customerId: string, scope = 'customers.data') =>
  request(app)
    .get(`/internal/customers/${customerId}/data`)
    .set('Authorization', `Bearer ${await identity.signService(scope)}`);

/** One stamp, one used code and one rating with a comment. */
async function addCustomer(customerId: string): Promise<string> {
  const [card, promotion, order, feedback] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const created_at = new Date('2026-12-20T12:00:00.000Z');
  await insert('loyalty_cards', { id: card, venue_id: VENUE_ID, customer_id: customerId, stamps: 1 });
  await insert('loyalty_ledger', { id: randomUUID(), card_id: card, order_id: order, kind: 'stamp' });
  await insert('promotions', { id: promotion, venue_id: VENUE_ID, code: card.slice(0, 8), kind: 'fixed', value: 100 });
  await insert('promotion_redemptions', {
    id: randomUUID(),
    promotion_id: promotion,
    order_id: order,
    customer_id: customerId,
    discount_cents: 100,
  });
  await insert('feedback_orders', {
    order_id: order,
    venue_id: VENUE_ID,
    customer_id: customerId,
    tracking_token_hash: 'a'.repeat(64),
  });
  await insert('feedback', {
    id: feedback,
    venue_id: VENUE_ID,
    order_id: order,
    order_number: 7,
    rating: 5,
    comment: 'Soy Ana, muy rico',
    created_at,
  });
  await insert('review_requests', {
    feedback_id: feedback,
    order_id: order,
    customer_id: customerId,
    status: 'sent',
    created_at,
  });
  return order;
}

const erase = (customerId: string | null, orderIds: string[]) =>
  withTransaction(db.pool, (tx) => eraseCustomerData(tx, customerId, orderIds));
const EMPTY = { loyalty_cards: [], loyalty_movements: [], promotions_used: [], ratings: [] };

describe('the data of a customer in growth', () => {
  it('answers what growth keeps about that customer only', async () => {
    const order = await addCustomer(ANA);
    const res = await read(ANA);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'growth', 'getInternalCustomersByIdData');
    expect(res.body).toMatchObject({
      loyalty_cards: [{ stamps: 1, rewards_available: 0 }],
      loyalty_movements: [{ order_id: order, kind: 'stamp' }],
      promotions_used: [{ order_id: order, discount_cents: 100 }],
      ratings: [{ order_id: order, rating: 5, comment: 'Soy Ana, muy rico' }],
    });
    expect((await read(BEA)).body).toEqual(EMPTY);
  });

  it('forgets a customer and nobody else, and keeps the rating and the discount without a name', async () => {
    const order = await addCustomer(BEA);
    await erase(BEA, []);
    expect((await read(BEA)).body).toEqual(EMPTY);
    expect((await read(ANA)).body.loyalty_cards).toHaveLength(1);
    const [ratings] = await db.pool.query<RowDataPacket[]>('SELECT rating, comment FROM feedback WHERE order_id = ?', [
      order,
    ]);
    expect(ratings).toEqual([{ rating: 5, comment: null }]);
    const [requests] = await db.pool.query<RowDataPacket[]>('SELECT 1 FROM review_requests WHERE customer_id = ?', [
      BEA,
    ]);
    expect(requests).toEqual([]);
    const [used] = await db.pool.query<RowDataPacket[]>(
      'SELECT customer_id, discount_cents FROM promotion_redemptions WHERE order_id = ?',
      [order],
    );
    expect(used).toEqual([{ customer_id: null, discount_cents: 100 }]);
  });

  it('clears the comment of an order that is not linked to the account', async () => {
    const order = await addCustomer(BEA);
    await db.pool.query('UPDATE feedback_orders SET customer_id = NULL WHERE order_id = ?', [order]);
    await erase(null, [order]);
    const [ratings] = await db.pool.query<RowDataPacket[]>('SELECT comment FROM feedback WHERE order_id = ?', [order]);
    expect(ratings).toEqual([{ comment: null }]);
  });

  it('is only for a service token with customers.data', async () => {
    expect((await read(ANA, 'orders.history')).status).toBe(403);
    expect((await request(app).get(`/internal/customers/${ANA}/data`)).status).toBe(401);
  });
});
