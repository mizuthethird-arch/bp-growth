import { randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLoyaltyService } from '../src/application/loyalty.service.js';
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';
const LUIS = '55555555-5555-4555-8555-555555555552';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let loyalty: ReturnType<typeof createLoyaltyService>;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  loyalty = createLoyaltyService({ pool: db.pool });
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

beforeEach(async () => {
  for (const table of ['loyalty_ledger', 'loyalty_cards', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
  await db.pool.query(
    "UPDATE loyalty_programs SET stamps_required = 10, reward_label = 'Una ración gratis', active = 1 WHERE venue_id = ?",
    [VENUE_ID],
  );
});

const collected = (customerId: string | null, orderId = randomUUID()) =>
  withTransaction(db.pool, (tx) => loyalty.onCollected(tx, VENUE_ID, { order_id: orderId, customer_id: customerId }));
const cancelled = (orderId: string) =>
  withTransaction(db.pool, (tx) => loyalty.onCancelled(tx, VENUE_ID, { order_id: orderId }));

async function stampEvents(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    "SELECT payload FROM outbox WHERE type = 'loyalty.stamp_added' ORDER BY occurred_at",
  );
  return rows.map((row) => {
    const payload = typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload'];
    return (payload as { data: Record<string, unknown> }).data;
  });
}

async function asCustomer(path: string, customerId: string) {
  const token = await identity.signCustomer(customerId);
  return request(testApp(identity, db.pool)).get(`/api/v1${path}`).set('Cookie', `__Host-bp_c_at=${token}`);
}

async function asStaff(
  method: 'put' | 'post',
  path: string,
  permissions: string[],
  options: { extra?: Record<string, unknown>; csrf?: boolean; body?: object } = {},
) {
  const token = await identity.signStaff(permissions, options.extra);
  const agent = request(testApp(identity, db.pool));
  let call = agent[method](`/api/v1${path}`).set('Cookie', `__Host-bp_s_at=${token}; __Host-bp_csrf=${CSRF}`);
  if (options.csrf !== false) call = call.set('Origin', ORIGIN).set('X-CSRF-Token', CSRF);
  return options.body === undefined ? call : call.send(options.body);
}

async function cardId(customerId: string): Promise<string> {
  return String((await asCustomer('/me/loyalty', customerId)).body.card_id);
}

describe('stamps from collected orders', () => {
  it('adds one stamp per collected order of an account holder and publishes loyalty.stamp_added', async () => {
    await collected(ANA);
    await collected(ANA);
    const card = (await asCustomer('/me/loyalty', ANA)).body;
    expect(card).toMatchObject({
      stamps: 2,
      stamps_required: 10,
      rewards_available: 0,
      reward_label: 'Una ración gratis',
    });
    const events = await stampEvents();
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual({ customer_id: ANA, card_id: card.card_id, stamps: 2, rewards_available: 0 });
  });

  it('adds nothing for a redelivered event of the same order', async () => {
    const order = randomUUID();
    await collected(ANA, order);
    await collected(ANA, order);
    expect((await asCustomer('/me/loyalty', ANA)).body.stamps).toBe(1);
    expect(await stampEvents()).toHaveLength(1);
  });

  it('gives no stamp to a guest order', async () => {
    await collected(null);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM loyalty_cards');
    expect(Number(rows[0]?.['n'])).toBe(0);
  });

  it('gives no stamp while the program is off', async () => {
    await db.pool.query('UPDATE loyalty_programs SET active = 0 WHERE venue_id = ?', [VENUE_ID]);
    await collected(ANA);
    expect((await asCustomer('/me/loyalty', ANA)).body).toMatchObject({ card_id: null, stamps: 0, active: false });
  });

  it('turns ten collected orders into one reward', async () => {
    for (let index = 0; index < 10; index += 1) await collected(ANA);
    expect((await asCustomer('/me/loyalty', ANA)).body).toMatchObject({ stamps: 0, rewards_available: 1 });
    expect((await stampEvents()).at(-1)).toMatchObject({ stamps: 0, rewards_available: 1 });
  });

  it('uses the default program for a venue that never saved one', async () => {
    await db.pool.query('DELETE FROM loyalty_programs');
    try {
      expect((await asCustomer('/me/loyalty', ANA)).body).toEqual({
        card_id: null,
        stamps: 0,
        stamps_required: 10,
        rewards_available: 0,
        reward_label: 'Una ración gratis',
        active: true,
      });
    } finally {
      await db.pool.query('INSERT INTO loyalty_programs (venue_id) VALUES (?)', [VENUE_ID]);
    }
  });
});

describe('an order cancelled after collection', () => {
  it('takes back its stamp once', async () => {
    const order = randomUUID();
    await collected(ANA);
    await collected(ANA, order);
    await cancelled(order);
    await cancelled(order);
    expect((await asCustomer('/me/loyalty', ANA)).body.stamps).toBe(1);
  });

  it('takes back the unused reward its stamp completed', async () => {
    let last = '';
    for (let index = 0; index < 10; index += 1) {
      last = randomUUID();
      await collected(ANA, last);
    }
    await cancelled(last);
    expect((await asCustomer('/me/loyalty', ANA)).body).toMatchObject({ stamps: 9, rewards_available: 0 });
  });

  it('changes nothing for an order that got no stamp', async () => {
    await collected(ANA);
    await cancelled(randomUUID());
    expect((await asCustomer('/me/loyalty', ANA)).body.stamps).toBe(1);
  });

  it('changes nothing when the card belongs to another venue', async () => {
    const order = randomUUID();
    await collected(ANA, order);
    await withTransaction(db.pool, (tx) => loyalty.onCancelled(tx, 'other-venue', { order_id: order }));
    expect((await asCustomer('/me/loyalty', ANA)).body.stamps).toBe(1);
  });
});

describe('GET /me/loyalty', () => {
  it('answers the card of the signed-in customer only, never cached, as the contract says', async () => {
    await collected(ANA);
    const ana = await asCustomer('/me/loyalty', ANA);
    expect(ana.status).toBe(200);
    expect(ana.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(ana, 'growth', 'getMeLoyalty');
    const luis = await asCustomer('/me/loyalty', LUIS);
    expect(luis.body).toMatchObject({ card_id: null, stamps: 0 });
  });

  it('refuses without a customer session, and a staff token', async () => {
    expect((await request(testApp(identity, db.pool)).get('/api/v1/me/loyalty')).status).toBe(401);
    const staff = await identity.signStaff(['growth.manage']);
    const response = await request(testApp(identity, db.pool))
      .get('/api/v1/me/loyalty')
      .set('Cookie', `__Host-bp_c_at=${staff}`);
    expect(response.status).toBe(401);
  });
});

describe('PUT /loyalty/program', () => {
  it('lets growth.manage change the card size, the reward and whether it is on', async () => {
    const body = { stamps_required: 8, reward_label: 'Un pincho gratis', active: true };
    const response = await asStaff('put', '/loyalty/program', ['growth.manage'], { body });
    expect(response.status).toBe(200);
    expect(response.body).toEqual(body);
    expectMatchesOpenApi(response, 'growth', 'putLoyaltyProgram');
    expect((await asCustomer('/me/loyalty', ANA)).body).toMatchObject({
      stamps_required: 8,
      reward_label: 'Un pincho gratis',
    });
  });

  it.each([
    { stamps_required: 1, reward_label: 'x', active: true },
    { stamps_required: 51, reward_label: 'x', active: true },
    { stamps_required: 10, reward_label: '  ', active: true },
    { stamps_required: 10, reward_label: 'x', active: true, venue_id: 'other' },
    { stamps_required: 10, reward_label: 'x' },
  ])('refuses the body %j', async (body) => {
    const response = await asStaff('put', '/loyalty/program', ['growth.manage'], { body });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_error');
  });

  it('refuses staff without growth.manage, and without the CSRF pair', async () => {
    const body = { stamps_required: 8, reward_label: 'x', active: true };
    expect((await asStaff('put', '/loyalty/program', ['payments.comp'], { body })).status).toBe(403);
    expect((await asStaff('put', '/loyalty/program', ['growth.manage'], { csrf: false, body })).status).toBe(403);
  });
});

describe('POST /loyalty/cards/{id}/redeem', () => {
  async function cardWithReward(): Promise<string> {
    for (let index = 0; index < 10; index += 1) await collected(ANA);
    return cardId(ANA);
  }

  it('uses one reward with payments.comp and refuses a second redeem with 409 already_redeemed', async () => {
    const id = await cardWithReward();
    const first = await asStaff('post', `/loyalty/cards/${id}/redeem`, ['payments.comp']);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ card_id: id, rewards_available: 0 });
    expectMatchesOpenApi(first, 'growth', 'postLoyaltyCardsByIdRedeem');
    const again = await asStaff('post', `/loyalty/cards/${id}/redeem`, ['payments.comp']);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_redeemed');
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT staff_id FROM loyalty_ledger WHERE kind = 'redeem'");
    expect(rows).toHaveLength(1);
  });

  it('answers 404 for an unknown card and for an id that is not a uuid', async () => {
    expect((await asStaff('post', `/loyalty/cards/${randomUUID()}/redeem`, ['payments.comp'])).status).toBe(404);
    expect((await asStaff('post', '/loyalty/cards/nope/redeem', ['payments.comp'])).status).toBe(404);
  });

  it('needs payments.comp, a recent PIN sign-in and the CSRF pair', async () => {
    const id = await cardWithReward();
    expect((await asStaff('post', `/loyalty/cards/${id}/redeem`, ['growth.manage'])).status).toBe(403);
    const oldPin = { amr: 'pin', iat: Math.floor(Date.now() / 1000) - 600 };
    const stale = await asStaff('post', `/loyalty/cards/${id}/redeem`, ['payments.comp'], { extra: oldPin });
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe('reauth_required');
    expect((await asStaff('post', `/loyalty/cards/${id}/redeem`, ['payments.comp'], { csrf: false })).status).toBe(403);
    const freshPin = await asStaff('post', `/loyalty/cards/${id}/redeem`, ['payments.comp'], { extra: { amr: 'pin' } });
    expect(freshPin.status).toBe(200);
  });
});

describe('health', () => {
  it('is ready when MySQL and RabbitMQ answer', async () => {
    const response = await request(testApp(identity, db.pool)).get('/readyz');
    expect(response.status).toBe(200);
  });
});
