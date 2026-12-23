import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFeedbackService } from '../src/application/feedback.service.js';
import { noReviews, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const OTHER_VENUE = '99999999-9999-4999-8999-999999999999';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let feedback: ReturnType<typeof createFeedbackService>;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  feedback = createFeedbackService({ pool: db.pool, reviewRequests: noReviews });
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of ['feedback', 'feedback_orders', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
});

interface TestOrder {
  id: string;
  token: string;
  number: number;
  venue: string;
}

const newOrder = (number = 44, venue = VENUE_ID): TestOrder => ({
  id: randomUUID(),
  token: randomBytes(16).toString('hex'),
  number,
  venue,
});
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const created = (order: TestOrder, hash: string | null = sha256(order.token)) =>
  withTransaction(db.pool, (tx) =>
    feedback.onOrderCreated(tx, order.venue, {
      order_id: order.id,
      number: order.number,
      tracking_token_hash: hash,
      customer_id: null,
    }),
  );
const collected = (order: TestOrder) =>
  withTransaction(db.pool, (tx) => feedback.onOrderCollected(tx, order.venue, { order_id: order.id }));

async function collectedOrder(number = 44, venue = VENUE_ID): Promise<TestOrder> {
  const order = newOrder(number, venue);
  await created(order);
  await collected(order);
  return order;
}

const rate = (id: string, token: string | null, body: object = { rating: 5 }) => {
  const call = request(testApp(identity, db.pool)).post(`/api/v1/orders/${id}/feedback`);
  if (token !== null) call.set('X-Tracking-Token', token);
  return call.send(body);
};
const list = async (query = '', permissions = ['reports.view'], extra: Record<string, unknown> = {}) =>
  request(testApp(identity, db.pool))
    .get(`/api/v1/feedback${query}`)
    .set('Cookie', `__Host-bp_s_at=${await identity.signStaff(permissions, extra)}`);

async function published(): Promise<{ type: string; venue_id: string; data: Record<string, unknown> }[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'feedback.received'");
  return rows.map((row) => (typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload']));
}

describe('POST /orders/:id/feedback', () => {
  it('stores the rating of a collected order without a CSRF header and matches the contract', async () => {
    const order = await collectedOrder(44);
    const res = await rate(order.id, order.token, { rating: 4, comment: ' <b>Muy</b> rico\n¡Gracias! 🐙 ' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      order_id: order.id,
      order_number: 44,
      rating: 4,
      comment: 'Muy rico ¡Gracias! 🐙',
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'growth', 'postOrdersByIdFeedback');
  });

  it.each([
    ['no comment', { rating: 1 }],
    ['a null comment', { rating: 1, comment: null }],
    ['a blank comment', { rating: 1, comment: '  \n ' }],
  ])('stores null for %s', async (_name, body) => {
    const order = await collectedOrder();
    const res = await rate(order.id, order.token, body);
    expect(res.status).toBe(201);
    expect(res.body.comment).toBeNull();
  });

  it('takes a comment of 500 characters', async () => {
    const order = await collectedOrder();
    expect((await rate(order.id, order.token, { rating: 5, comment: 'a'.repeat(500) })).status).toBe(201);
  });

  it('answers the same 404 for every token or order that does not match', async () => {
    const order = await collectedOrder();
    const other = await collectedOrder(45);
    const refusals = [
      await rate(order.id, null),
      await rate(order.id, 'nope'),
      await rate(order.id, order.token.slice(1)),
      await rate(order.id, `${order.token}0`),
      await rate(order.id, 'A'.repeat(32)),
      await rate(order.id, '0'.repeat(32)),
      await rate(order.id, sha256(order.token)),
      await rate(order.id, other.token),
      await rate('not-a-uuid', order.token),
      await rate(randomUUID(), order.token),
    ];
    for (const res of refusals) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
      expect(res.body).toEqual(refusals[0]?.body);
    }
    expect(await published()).toEqual([]);
  });

  it('answers 404 for an order that came without a token hash', async () => {
    const order = newOrder();
    await created(order, null);
    await collected(order);
    expect((await rate(order.id, order.token)).status).toBe(404);
  });

  it('answers 409 not_collected before the pickup, only to the right token', async () => {
    const order = newOrder();
    await created(order);
    const res = await rate(order.id, order.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_collected');
    expectMatchesOpenApi(res, 'growth', 'postOrdersByIdFeedback');
    expect((await rate(order.id, '0'.repeat(32))).status).toBe(404);
    expect(await published()).toEqual([]);
  });

  it('keeps the first rating and answers 409 already_rated to the second', async () => {
    const order = await collectedOrder();
    await rate(order.id, order.token, { rating: 5, comment: 'Primera' });
    const res = await rate(order.id, order.token, { rating: 1, comment: 'Segunda' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('already_rated');
    expect((await list()).body.items).toMatchObject([{ rating: 5, comment: 'Primera' }]);
    expect(await published()).toHaveLength(1);
  });

  it('stores one rating when two arrive at once', async () => {
    const order = await collectedOrder();
    const answers = await Promise.all([rate(order.id, order.token), rate(order.id, order.token)]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(answers.find((res) => res.status === 409)?.body.error.code).toBe('already_rated');
    expect((await list()).body.items).toHaveLength(1);
    expect(await published()).toHaveLength(1);
  });

  it.each([
    ['a rating of 0', { rating: 0 }],
    ['a rating of 6', { rating: 6 }],
    ['a rating of 2.5', { rating: 2.5 }],
    ['a rating as text', { rating: '5' }],
    ['no rating', { comment: 'Muy rico' }],
    ['a comment over 500 characters', { rating: 5, comment: 'a'.repeat(501) }],
    ['a comment that is not text', { rating: 5, comment: 7 }],
    ['an unknown field', { rating: 5, extra: 1 }],
  ])('refuses %s', async (_name, body) => {
    const order = await collectedOrder();
    const res = await rate(order.id, order.token, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(await published()).toEqual([]);
  });

  it('is stopped by the rate limit', async () => {
    const order = await collectedOrder();
    const stop = (_req: unknown, res: { status: (n: number) => { end: () => void } }) => res.status(429).end();
    const res = await request(testApp(identity, db.pool, undefined, stop as never))
      .post(`/api/v1/orders/${order.id}/feedback`)
      .set('X-Tracking-Token', order.token)
      .send({ rating: 5 });
    expect(res.status).toBe(429);
    expect(await published()).toEqual([]);
  });

  it('publishes feedback.received once, without the comment', async () => {
    const order = await collectedOrder(44);
    const res = await rate(order.id, order.token, { rating: 2, comment: 'Llegó frío' });
    const events = await published();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'feedback.received', venue_id: VENUE_ID });
    expect(events[0]?.data).toEqual({ feedback_id: res.body.id, order_id: order.id, number: 44, rating: 2 });
  });
});

describe('the order events', () => {
  it('open the rating when order.collected comes before order.created', async () => {
    const order = newOrder(46);
    await collected(order);
    expect((await rate(order.id, order.token)).status).toBe(404);
    await created(order);
    const res = await rate(order.id, order.token);
    expect(res.status).toBe(201);
    expect(res.body.order_number).toBe(46);
  });

  it('can repeat without harm, also after the rating', async () => {
    const order = await collectedOrder();
    await created(order);
    await collected(order);
    expect((await rate(order.id, order.token)).status).toBe(201);
    await created(order);
    await collected(order);
    expect((await rate(order.id, order.token)).body.error.code).toBe('already_rated');
    expect((await list()).body.items).toHaveLength(1);
  });
});

describe('GET /feedback', () => {
  async function ratedOrders(count: number, venue = VENUE_ID): Promise<string[]> {
    const ids: string[] = [];
    for (let number = 1; number <= count; number += 1) {
      const order = await collectedOrder(number, venue);
      expect((await rate(order.id, order.token)).status).toBe(201);
      ids.push(order.id);
    }
    return ids;
  }

  async function readPages(limit: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const res = await list(`?limit=${String(limit)}${query}`);
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(limit);
      seen.push(...res.body.items.map((item: { order_id: string }) => item.order_id));
      cursor = res.body.next_cursor;
    } while (cursor !== null && seen.length < 20);
    return seen;
  }

  it('lists the ratings newest first and matches the contract', async () => {
    const ids = await ratedOrders(3);
    for (const [index, id] of ids.entries()) {
      await db.pool.query('UPDATE feedback SET created_at = ? WHERE order_id = ?', [
        new Date(Date.UTC(2026, 11, 20 + index)),
        id,
      ]);
    }
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.items.map((item: { order_id: string }) => item.order_id)).toEqual([...ids].reverse());
    expect(res.body.next_cursor).toBeNull();
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'growth', 'getFeedback');
    expect(await readPages(2)).toEqual([...ids].reverse());
  });

  it('answers an empty page when there are no ratings', async () => {
    expect((await list()).body).toEqual({ items: [], next_cursor: null });
  });

  it('pages with no gaps or repeats when the ratings have the same time', async () => {
    const ids = await ratedOrders(5);
    await db.pool.query('UPDATE feedback SET created_at = ?', [new Date('2026-12-21T12:00:00.000Z')]);
    const seen = await readPages(2);
    expect(seen).toHaveLength(5);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('shows only the venue of the staff member', async () => {
    const [mine] = await ratedOrders(1);
    const [theirs] = await ratedOrders(1, OTHER_VENUE);
    expect((await list()).body.items).toMatchObject([{ order_id: mine }]);
    const other = await list('', ['reports.view'], { venue_id: OTHER_VENUE });
    expect(other.body.items).toMatchObject([{ order_id: theirs }]);
  });

  it.each(['?cursor=nope', '?limit=0', '?limit=101', '?limit=abc'])('answers 400 for %s', async (query) => {
    const res = await list(query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('needs reports.view and a session', async () => {
    expect((await list('', ['orders.view'])).status).toBe(403);
    expect((await request(testApp(identity, db.pool)).get('/api/v1/feedback')).status).toBe(401);
  });
});
