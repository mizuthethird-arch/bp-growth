import { randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertPromotion, usageOf } from '../src/infrastructure/promotions.repository.js';
import { requireRecentSignIn } from '../src/http/recent-sign-in.js';
import type { Db } from '../src/infrastructure/loyalty.repository.js';
import type { Request, Response } from 'express';
import { createPromotionsService } from '../src/application/promotions.service.js';
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let promotions: ReturnType<typeof createPromotionsService>;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  promotions = createPromotionsService({ pool: db.pool });
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of ['promotion_redemptions', 'promotions']) await db.pool.query(`DELETE FROM ${table}`);
});

const create = async (body: object, permissions = ['growth.manage'], csrf = true) => {
  const token = await identity.signStaff(permissions);
  let call = request(testApp(identity, db.pool))
    .post('/api/v1/promotions')
    .set('Cookie', `__Host-bp_s_at=${token}; __Host-bp_csrf=${CSRF}`);
  if (csrf) call = call.set('Origin', ORIGIN).set('X-CSRF-Token', CSRF);
  return call.send(body);
};
const check = (body: object) => request(testApp(identity, db.pool)).post('/api/v1/orders/quote/promo').send(body);
const evaluate = async (body: object, scope = 'promotions.evaluate') =>
  request(testApp(identity, db.pool))
    .post('/internal/promotions/evaluate')
    .set('Authorization', `Bearer ${await identity.signService(scope)}`)
    .send(body);
const redeem = (promotionId: string | null, customerId: string | null = null, orderId = randomUUID()) =>
  withTransaction(db.pool, (tx) =>
    promotions.onOrderCreated(tx, {
      order_id: orderId,
      customer_id: customerId,
      promotion_id: promotionId,
      discount_cents: 100,
    }),
  );
const redemptions = async (): Promise<number> => {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM promotion_redemptions');
  return Number(rows[0]?.['n']);
};

describe('GET /promotions', () => {
  const list = async (permissions = ['growth.manage']) =>
    request(testApp(identity, db.pool))
      .get('/api/v1/promotions')
      .set('Cookie', `__Host-bp_s_at=${await identity.signStaff(permissions)}`);

  it('lists the codes of the venue, newest first, with their uses', async () => {
    const first = await create({ code: 'FIRST', kind: 'percent', value: 10 });
    await create({
      code: 'SECOND',
      kind: 'fixed',
      value: 300,
      min_basket_cents: 1500,
      starts_at: '2026-12-01T00:00:00.000Z',
      ends_at: '2027-01-01T00:00:00.000Z',
      max_redemptions: 50,
      per_customer_limit: 1,
    });
    await db.pool.query("UPDATE promotions SET created_at = '2026-01-01' WHERE code = 'FIRST'");
    await redeem(String(first.body.id));
    await redeem(String(first.body.id));
    const res = await list();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'growth', 'getPromotions');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.items).toMatchObject([
      {
        code: 'SECOND',
        kind: 'fixed',
        starts_at: '2026-12-01T00:00:00.000Z',
        ends_at: '2027-01-01T00:00:00.000Z',
        max_redemptions: 50,
        per_customer_limit: 1,
        redemptions: 0,
      },
      { code: 'FIRST', kind: 'percent', starts_at: null, max_redemptions: null, redemptions: 2 },
    ]);
  });

  it('keeps the codes of another venue out, and needs growth.manage', async () => {
    await create({ code: 'OTHER', kind: 'percent', value: 10 });
    await db.pool.query('UPDATE promotions SET venue_id = UUID()');
    expect((await list()).body).toEqual({ items: [] });
    expect((await list(['orders.view'])).status).toBe(403);
  });
});

describe('POST /promotions', () => {
  it('creates a code in upper case and matches the contract', async () => {
    const res = await create({ code: 'verano10', kind: 'percent', value: 10 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      code: 'VERANO10',
      kind: 'percent',
      value: 10,
      min_basket_cents: 0,
      redemptions: 0,
    });
    expectMatchesOpenApi(res, 'growth', 'postPromotions');
  });

  it('refuses the same code twice, whatever its case', async () => {
    await create({ code: 'VERANO10', kind: 'percent', value: 10 });
    const res = await create({ code: 'verano10', kind: 'fixed', value: 100 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('code_taken');
  });

  it.each([
    ['a percent over 100', { code: 'ABC', kind: 'percent', value: 101 }],
    ['a value of 0', { code: 'ABC', kind: 'fixed', value: 0 }],
    ['a code with a space', { code: 'A B', kind: 'fixed', value: 100 }],
    ['a code too short', { code: 'AB', kind: 'fixed', value: 100 }],
    [
      'an end before the start',
      { code: 'ABC', kind: 'fixed', value: 100, starts_at: '2026-12-22T00:00:00Z', ends_at: '2026-12-21T00:00:00Z' },
    ],
    ['a limit of 0', { code: 'ABC', kind: 'fixed', value: 100, max_redemptions: 0 }],
    ['an unknown field', { code: 'ABC', kind: 'fixed', value: 100, extra: 1 }],
  ])('refuses %s', async (_name, body) => {
    const res = await create(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('needs growth.manage, a session and the CSRF header', async () => {
    const body = { code: 'ABC', kind: 'fixed', value: 100 };
    expect((await create(body, ['orders.view'])).status).toBe(403);
    expect((await create(body, ['growth.manage'], false)).status).toBe(403);
    expect((await request(testApp(identity, db.pool)).post('/api/v1/promotions').send(body)).status).toBe(401);
  });
});

describe('POST /orders/quote/promo', () => {
  it('prices a valid code and matches the contract', async () => {
    await create({ code: 'VERANO10', kind: 'percent', value: 10 });
    const res = await check({ code: ' verano10 ', subtotal_cents: 2000 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ code: 'VERANO10', discount_cents: 200, total_cents: 1800 });
    expectMatchesOpenApi(res, 'growth', 'postOrdersQuotePromo');
  });

  it.each([
    ['an unknown code', { code: 'NOPE', subtotal_cents: 2000 }, 'promo_invalid'],
    ['a basket under the minimum', { code: 'MIN', subtotal_cents: 900 }, 'promo_min_basket'],
  ])('answers 409 for %s', async (_name, body, code) => {
    await create({ code: 'MIN', kind: 'fixed', value: 100, min_basket_cents: 1000 });
    const res = await check(body);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(code);
    expectMatchesOpenApi(res, 'growth', 'postOrdersQuotePromo');
  });

  it('answers 409 promo_expired for a code that ended', async () => {
    await create({ code: 'OLD', kind: 'fixed', value: 100, ends_at: '2020-01-01T00:00:00Z' });
    expect((await check({ code: 'OLD', subtotal_cents: 2000 })).body.error.code).toBe('promo_expired');
  });

  it('answers 400 for a body that is not a code and a subtotal', async () => {
    expect((await check({ code: 'X' })).status).toBe(400);
    expect((await check({ code: 'X', subtotal_cents: -1 })).status).toBe(400);
    expect((await check({ code: 'X', subtotal_cents: 1, extra: 1 })).status).toBe(400);
  });

  it('is stopped by the rate limit', async () => {
    const stop = (_req: unknown, res: { status: (n: number) => { end: () => void } }) => res.status(429).end();
    const res = await request(testApp(identity, db.pool, stop as never))
      .post('/api/v1/orders/quote/promo')
      .send({ code: 'X', subtotal_cents: 1 });
    expect(res.status).toBe(429);
  });
});

describe('POST /internal/promotions/evaluate', () => {
  it('counts each redemption once and refuses when the code is used up', async () => {
    const made = await create({ code: 'TWICE', kind: 'fixed', value: 100, max_redemptions: 2 });
    const id = made.body.id as string;
    await redeem(id);
    await redeem(id, null, 'same-order');
    await redeem(id, null, 'same-order');
    expect(await redemptions()).toBe(2);
    const res = await evaluate({ code: 'TWICE', subtotal_cents: 1000 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('promo_used_up');
  });

  it('checks the limit per customer only for that customer', async () => {
    const made = await create({ code: 'ONCE', kind: 'fixed', value: 100, per_customer_limit: 1 });
    await redeem(made.body.id as string, ANA);
    expect((await evaluate({ code: 'ONCE', subtotal_cents: 1000, customer_id: ANA })).body.error.code).toBe(
      'promo_used_up',
    );
    expect((await evaluate({ code: 'ONCE', subtotal_cents: 1000, customer_id: randomUUID() })).status).toBe(200);
    expect((await evaluate({ code: 'ONCE', subtotal_cents: 1000 })).status).toBe(200);
  });

  it('matches the contract', async () => {
    await create({ code: 'FIXED', kind: 'fixed', value: 300 });
    const res = await evaluate({ code: 'FIXED', subtotal_cents: 1000, customer_id: ANA });
    expect(res.body).toMatchObject({ discount_cents: 300, total_cents: 700 });
    expectMatchesOpenApi(res, 'growth', 'postInternalPromotionsEvaluate');
  });

  it('needs the promotions.evaluate scope and refuses a staff cookie', async () => {
    expect((await evaluate({ code: 'X', subtotal_cents: 1 }, 'orders.total')).status).toBe(403);
    const staff = await identity.signStaff(['growth.manage']);
    const res = await request(testApp(identity, db.pool))
      .post('/internal/promotions/evaluate')
      .set('Cookie', `__Host-bp_s_at=${staff}`)
      .send({ code: 'X', subtotal_cents: 1 });
    expect([401, 403]).toContain(res.status);
  });

  it('answers 400 for a customer_id that is not a UUID', async () => {
    expect((await evaluate({ code: 'X', subtotal_cents: 1, customer_id: 'nope' })).status).toBe(400);
  });
});

describe('onOrderCreated', () => {
  it('ignores an order without a code and a code that does not exist', async () => {
    await redeem(null);
    await redeem(randomUUID());
    expect(await redemptions()).toBe(0);
  });
});

describe('promotions repository', () => {
  it('rethrows a database error that is not a duplicate code', async () => {
    const broken = { query: () => Promise.reject(Object.assign(new Error('db down'), { errno: 1205 })) };
    const input = {
      code: 'ABC',
      kind: 'fixed' as const,
      value: 1,
      min_basket_cents: 0,
      starts_at: null,
      ends_at: null,
      max_redemptions: null,
      per_customer_limit: null,
    };
    await expect(insertPromotion(broken as never, VENUE_ID, input)).rejects.toThrow('db down');
  });

  it('keeps the dates and limits of a code and refuses it before it starts or after it is switched off', async () => {
    const made = await create({
      code: 'LATER',
      kind: 'fixed',
      value: 100,
      starts_at: '2999-01-01T00:00:00.000Z',
      ends_at: '2999-02-01T00:00:00.000Z',
      max_redemptions: 5,
      per_customer_limit: 2,
    });
    expect(made.body).toMatchObject({
      starts_at: '2999-01-01T00:00:00.000Z',
      max_redemptions: 5,
      per_customer_limit: 2,
    });
    expect((await check({ code: 'LATER', subtotal_cents: 1000 })).body.error.code).toBe('promo_invalid');
    await create({ code: 'OFF', kind: 'fixed', value: 100 });
    await db.pool.query("UPDATE promotions SET active = 0 WHERE code = 'OFF'");
    expect((await check({ code: 'OFF', subtotal_cents: 1000 })).body.error.code).toBe('promo_invalid');
  });
});

describe('usageOf fallbacks', () => {
  it('returns zero when no row or empty fields come back', async () => {
    const empty = { query: async () => [[]] } as unknown as Db;
    expect(await usageOf(empty, 'p', null)).toEqual({ total: 0, by_customer: 0 });
    const blank = { query: async () => [[{}]] } as unknown as Db;
    expect(await usageOf(blank, 'p', 'c')).toEqual({ total: 0, by_customer: 0 });
  });
});

describe('requireRecentSignIn without an issue time', () => {
  it('refuses a PIN token that has no iat', () => {
    const token = `h.${Buffer.from(JSON.stringify({ amr: 'pin' })).toString('base64url')}.s`;
    const req = { headers: { cookie: `staff=${token}` } } as Request;
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } as unknown as Response;
    const next = vi.fn();
    requireRecentSignIn('staff')(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
});
