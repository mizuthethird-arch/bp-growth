import { randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RequestHandler } from 'express';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendGiftCard } from '../src/infrastructure/notify-client.js';
import type { CallPayments } from '../src/infrastructure/payments-client.js';
import { CSRF, giftServices, ORIGIN, STAFF_ID, startIdentity, testApp, type Identity } from './helpers.js';

const START = new Date('2026-12-24T12:00:00.000Z');
const ORDER = '66666666-6666-4666-8666-666666666666';
const CODE = /^BPRZ(-[A-HJ-NP-Z2-9]{4}){4}$/;
const DAY_MS = 86_400_000;

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let manager: string;
let now: Date;
const payments = vi.fn<CallPayments>();
const sendMail = vi.fn<SendGiftCard>();

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  manager = await identity.signStaff(['growth.manage'], { stf: STAFF_ID, name: 'Uxía Test' });
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of ['gift_cards', 'gift_card_redemptions', 'gift_card_movements']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  now = START;
  sendMail.mockReset().mockResolvedValue(true);
  payments.mockReset().mockImplementation(bar(1500));
});

/** A bp-payments that sells every card and has one order with this much left to pay. */
function bar(due: number): CallPayments {
  return (path, body) => {
    if (path.endsWith('/session')) {
      return Promise.resolve({ status: 201, body: { redirect_url: `https://pay.bp.localhost/${path}` } });
    }
    if (path.endsWith('/sale')) return Promise.resolve({ status: 204, body: {} });
    const { payment_id, max_cents } = body as { payment_id: string; max_cents: number };
    if (due === 0) return Promise.resolve(refusal(409, 'nothing_to_pay'));
    const amount_cents = Math.min(due, max_cents);
    due -= amount_cents;
    return Promise.resolve({ status: 201, body: { payment_id, amount_cents, left_to_pay_cents: due } });
  };
}
const refusal = (status: number, code: string) => ({ status, body: { error: { code } } });

const deps = () => ({ payments, sendMail, now: () => now });
const services = () => giftServices(db.pool, deps());
const app = (limits?: { buy: RequestHandler; code: RequestHandler }) =>
  testApp(identity, db.pool, undefined, undefined, undefined, { ...deps(), ...(limits && { limits }) });
const post = (path: string, body: object) => request(app()).post(`/api/v1/gift-cards${path}`).send(body);
const buy = (body: object = {}, key: string = randomUUID()) =>
  post('', { amount_cents: 3000, recipient_email: 'ana@example.com', ...body }).set('Idempotency-Key', key);
const staff = (method: 'get' | 'post', path: string, token = manager) => {
  const agent = request(app());
  return agent[method](`/api/v1/gift-cards${path}`)
    .set({ Origin: ORIGIN, 'X-CSRF-Token': CSRF })
    .set('Cookie', `__Host-bp_s_at=${token}; __Host-bp_csrf=${CSRF}`);
};
const issue = (body: object = {}, key: string = randomUUID()) =>
  staff('post', '/issue')
    .set('Idempotency-Key', key)
    .send({ amount_cents: 3000, paid_with: 'cash', ...body });
const redeem = (code: string, order_id = ORDER) => post('/redeem', { code, order_id });
const balance = async (code: string) => (await post('/balance', { code })).body.balance_cents as number;
const code = (res: { status: number; body: { error?: { code: string } } }) => [res.status, res.body.error?.code];
const pay = (id: string) => withTransaction(db.pool, (tx) => services().giftCards.onPaid(tx, id));
const refund = (payment_id: string, amount_cents: number, refund_id = randomUUID(), method = 'gift_card') =>
  withTransaction(db.pool, (tx) =>
    services().redemptions.onRefunded(tx, { refund_id, payment_id, order_id: ORDER, method, amount_cents }),
  );
const kinds = async (id: string) =>
  ((await staff('get', `/${id}/movements`)).body.items as { kind: string; amount_cents: number }[]).map((item) => [
    item.kind,
    item.amount_cents,
  ]);

describe('buying a gift card online', () => {
  it('opens the payment page and works only once it is paid', async () => {
    const res = await buy();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'growth', 'postGiftCards');
    const { id } = res.body as { id: string };
    const state = async () => (await request(app()).get(`/api/v1/gift-cards/${id}`)).body;
    expect(await state()).toEqual({ id, status: 'pending', amount_cents: 3000 });
    await services().giftCards.sendDueMails();
    expect(sendMail).not.toHaveBeenCalled();
    await pay(id);
    await pay(id);
    expect(await state()).toEqual({ id, status: 'active', amount_cents: 3000 });
    expect(await kinds(id)).toEqual([['issue', 3000]]);
  });

  it('mails the code once, and the code works', async () => {
    const { id } = (await buy({ message: 'Felicidades', locale: 'gl' })).body as { id: string };
    await pay(id);
    await Promise.all([services().giftCards.sendDueMails(), services().giftCards.sendDueMails()]);
    expect(sendMail).toHaveBeenCalledExactlyOnceWith({
      to: 'ana@example.com',
      locale: 'gl',
      code: expect.stringMatching(CODE),
      amount_cents: 3000,
      message: 'Felicidades',
      expires_at: new Date('2028-12-24T12:00:00.000Z'),
    });
    const mailed = String(sendMail.mock.calls[0]?.[0].code);
    const res = await post('/balance', { code: mailed.toLowerCase().replaceAll('-', ' ') });
    expect(res.body).toEqual({ last4: mailed.slice(-4), balance_cents: 3000, expires_at: '2028-12-24T12:00:00.000Z' });
    expectMatchesOpenApi(res, 'growth', 'postGiftCardsBalance');
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM gift_cards');
    expect(JSON.stringify(rows)).not.toContain(mailed);
  });

  it('tries a failed mail again after 1, 5, 30 and 120 minutes, always with the same code', async () => {
    sendMail.mockResolvedValue(false);
    await pay(((await buy()).body as { id: string }).id);
    for (const minutes of [0, 1, 5, 30, 120, 600]) {
      now = new Date(now.getTime() + minutes * 60_000);
      await services().giftCards.sendDueMails();
    }
    expect(sendMail).toHaveBeenCalledTimes(5);
    expect(new Set(sendMail.mock.calls.map(([mail]) => mail.code)).size).toBe(1);
  });

  it('keeps one card for a repeated request', async () => {
    const key = randomUUID();
    const first = await buy({}, key);
    expect((await buy({}, key)).body).toEqual(first.body);
    expect((await buy({ amount_cents: 5000 }, key)).body.id).not.toBe(first.body.id);
  });

  it('says why the payment page did not open', async () => {
    payments.mockResolvedValueOnce(refusal(503, 'online_payments_off'));
    const off = await buy();
    expect(code(off)).toEqual([503, 'online_payments_off']);
    expectMatchesOpenApi(off, 'growth', 'postGiftCards');
    payments.mockResolvedValueOnce(null);
    expect(code(await buy())).toEqual([503, 'payments_unavailable']);
  });

  it.each([
    { amount_cents: 499 },
    { amount_cents: 30_001 },
    { amount_cents: 10.5 },
    { recipient_email: 'nope' },
    { message: 'x'.repeat(201) },
    { locale: 'en' },
    { paid_with: 'cash' },
  ])('refuses %o', async (body) => {
    expect(code(await buy(body))).toEqual([422, 'validation_error']);
  });

  it('needs an idempotency key', async () => {
    expect((await post('', { amount_cents: 3000, recipient_email: 'a@b.es' })).status).toBe(400);
    expect((await buy({}, 'k'.repeat(101))).status).toBe(400);
  });

  it('fails for the payment of a card that does not exist, so the message is kept', async () => {
    await expect(pay(randomUUID())).rejects.toThrow('unknown gift card');
  });
});

describe('selling a gift card at the bar', () => {
  it('answers the code, also when the request is repeated, and records the sale', async () => {
    const key = randomUUID();
    const res = await issue({}, key);
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'growth', 'postGiftCardsIssue');
    expect(res.body.code).toMatch(CODE);
    expect((await issue({}, key)).body).toEqual(res.body);
    expect(payments).toHaveBeenCalledExactlyOnceWith(`gift-cards/${String(res.body.id)}/sale`, {
      amount_cents: 3000,
      method: 'cash',
      staff_id: STAFF_ID,
      staff_name: 'Uxía Test',
    });
    expect(await balance(res.body.code as string)).toBe(3000);
    await services().giftCards.sendDueMails();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('mails the code when there is an address', async () => {
    await issue({ recipient_email: 'ana@example.com' });
    await services().giftCards.sendDueMails();
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it('issues nothing without an open shift or without an answer of bp-payments', async () => {
    const key = randomUUID();
    payments.mockResolvedValueOnce(refusal(409, 'no_open_shift'));
    const closed = await issue({}, key);
    expect(code(closed)).toEqual([409, 'no_open_shift']);
    expectMatchesOpenApi(closed, 'growth', 'postGiftCardsIssue');
    payments.mockResolvedValueOnce(null);
    expect(code(await issue({}, key))).toEqual([503, 'payments_unavailable']);
    expect((await staff('get', '')).body.items).toEqual([]);
    expect((await issue({}, key)).status).toBe(201);
  });

  it('uses the user when the token has no staff member', async () => {
    const res = await staff('post', '/issue', await identity.signStaff(['growth.manage']))
      .set('Idempotency-Key', randomUUID())
      .send({ amount_cents: 500, paid_with: 'card_terminal' });
    expect(res.status).toBe(201);
    expect(payments.mock.calls[0]?.[1]).toMatchObject({ staff_id: STAFF_ID, staff_name: 'staff' });
  });

  it('refuses a payment that is not cash or the terminal', async () => {
    expect(code(await issue({ paid_with: 'bizum' }))).toEqual([422, 'validation_error']);
  });
});

describe('paying with a gift card', () => {
  const newCode = async () => (await issue()).body.code as string;

  it('pays the order in full and keeps the rest on the card', async () => {
    const card = (await issue()).body as { id: string; code: string };
    now = new Date(START.getTime() + DAY_MS);
    const res = await redeem(card.code);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'growth', 'postGiftCardsRedeem');
    expect(res.body).toMatchObject({ amount_cents: 1500, balance_cents: 1500, left_to_pay_cents: 0 });
    expect(await kinds(card.id)).toEqual([
      ['issue', 3000],
      ['redeem', -1500],
    ]);
  });

  it('pays a part when the order is bigger, and is spent for the next one', async () => {
    payments.mockImplementation(bar(5000));
    const card = await newCode();
    expect((await redeem(card)).body).toMatchObject({ amount_cents: 3000, balance_cents: 0, left_to_pay_cents: 2000 });
    expect(code(await redeem(card, randomUUID()))).toEqual([409, 'gift_card_spent']);
    expect(await balance(card)).toBe(0);
  });

  it('answers the same when it is repeated', async () => {
    const card = await newCode();
    const first = await redeem(card);
    payments.mockClear();
    expect((await redeem(card)).body).toEqual(first.body);
    expect(payments).not.toHaveBeenCalled();
  });

  it('never spends more than the balance with orders at the same time', async () => {
    payments.mockImplementation(bar(100_000));
    const card = await newCode();
    const answers = await Promise.all([1, 2, 3].map(() => redeem(card, randomUUID())));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
    expect(await balance(card)).toBe(0);
  });

  it.each([
    [404, 'not_found', 404],
    [409, 'nothing_to_pay', 409],
    [409, 'order_cancelled', 409],
    [409, 'split_open', 409],
  ])('gives the money back after a %i %s', async (status, reason, expected) => {
    const card = await newCode();
    payments.mockResolvedValueOnce(refusal(status, reason));
    expect(code(await redeem(card))).toEqual([expected, reason]);
    expect(await balance(card)).toBe(3000);
  });

  it.each([
    [503, 'order_total_unavailable'],
    [403, 'forbidden'],
  ])('gives the money back when payments refuses with %i %s', async (status, reason) => {
    const card = await newCode();
    payments.mockResolvedValueOnce(refusal(status, reason));
    expect(code(await redeem(card))).toEqual([503, 'payments_unavailable']);
    expect(await balance(card)).toBe(3000);
  });

  it('asks for the same payment again when payments did not answer', async () => {
    const card = await newCode();
    payments.mockResolvedValueOnce(null);
    expect(code(await redeem(card))).toEqual([503, 'payments_unavailable']);
    expect((await redeem(card)).body).toMatchObject({ amount_cents: 1500, balance_cents: 1500 });
    const [lost, again] = payments.mock.calls.slice(-2);
    expect(again).toEqual(lost);
  });

  it('finishes in the background what got no answer', async () => {
    const card = await newCode();
    payments.mockResolvedValueOnce(refusal(500, 'internal'));
    await redeem(card);
    expect(await balance(card)).toBe(0);
    await services().redemptions.retryOpen();
    expect(await balance(card)).toBe(1500);
    payments.mockClear();
    await services().redemptions.retryOpen();
    expect(payments).not.toHaveBeenCalled();
  });

  it('does not ask twice at the same time for the same order', async () => {
    const card = await newCode();
    let answer = (): void => undefined;
    payments.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(null))));
    const first = redeem(card).then((res) => res);
    await vi.waitFor(() => expect(payments).toHaveBeenCalledTimes(2));
    expect(code(await redeem(card))).toEqual([503, 'payments_unavailable']);
    await services().redemptions.retryOpen();
    expect(payments).toHaveBeenCalledTimes(2);
    answer();
    await first;
  });

  it('refuses an unknown, unpaid or expired card with the same answer', async () => {
    const invalid = [404, 'gift_card_invalid'];
    expect(code(await redeem('BPRZ-AAAA-BBBB-CCCC-DDDD'))).toEqual(invalid);
    const card = await newCode();
    await db.pool.query('UPDATE gift_cards SET paid_at = NULL, expires_at = NULL');
    expect(code(await redeem(card))).toEqual(invalid);
    expect(code(await post('/balance', { code: card }))).toEqual(invalid);
    const old = await newCode();
    now = new Date('2028-12-24T12:00:00.000Z');
    expect(code(await redeem(old))).toEqual(invalid);
    expect(code(await post('/balance', { code: old }))).toEqual(invalid);
  });

  it('refuses a wrong body', async () => {
    expect(code(await redeem('short'))).toEqual([422, 'validation_error']);
    expect(code(await redeem('BPRZ-AAAA-BBBB-CCCC-DDDD', 'nope'))).toEqual([422, 'validation_error']);
    expect(code(await post('/balance', {}))).toEqual([422, 'validation_error']);
  });
});

describe('the refund of an order paid with a gift card', () => {
  it('goes back to the card once', async () => {
    const card = (await issue()).body as { id: string; code: string };
    const { payment_id } = (await redeem(card.code)).body as { payment_id: string };
    now = new Date(START.getTime() + DAY_MS);
    const refundId = randomUUID();
    await refund(payment_id, 1500, refundId);
    await refund(payment_id, 1500, refundId);
    expect(await balance(card.code)).toBe(3000);
    expect((await kinds(card.id)).at(-1)).toEqual(['refund', 1500]);
  });

  it('ignores the refunds of other payments and waits for an unfinished one', async () => {
    await refund(randomUUID(), 500, randomUUID(), 'cash');
    await expect(refund(randomUUID(), 500)).rejects.toThrow('unknown gift card payment');
    const { code: card } = (await issue()).body as { code: string };
    payments.mockResolvedValueOnce(null);
    await redeem(card);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT id FROM gift_card_redemptions');
    await expect(refund(String(rows[0]?.['id']), 500)).rejects.toThrow('unknown gift card payment');
  });
});

describe('the board of the bar', () => {
  it('lists the cards with the totals of the month', async () => {
    now = new Date('2026-11-20T12:00:00.000Z');
    await issue({ amount_cents: 2000 });
    now = START;
    await buy();
    const { code: card } = (await issue()).body as { code: string };
    await redeem(card);
    const res = await staff('get', '');
    expectMatchesOpenApi(res, 'growth', 'getGiftCards');
    expect(res.body).toMatchObject({
      live_balance_cents: 3500,
      sold_month: { count: 1, amount_cents: 3000 },
      redeemed_month: { count: 1, amount_cents: 1500 },
      items: [
        { last4: card.slice(-4), balance_cents: 1500, status: 'active', recipient_email: null },
        { amount_cents: 2000, balance_cents: 2000 },
      ],
      redemptions: [{ last4: card.slice(-4), order_id: ORDER, amount_cents: 1500 }],
    });
    const { id } = (res.body.items as { id: string }[])[0] as { id: string };
    expectMatchesOpenApi(await staff('get', `/${id}/movements`), 'growth', 'getGiftCardsByIdMovements');
  });

  it('answers 404 for a card that does not exist or is of another venue', async () => {
    const { id } = (await issue()).body as { id: string };
    await db.pool.query('UPDATE gift_cards SET venue_id = ?', [randomUUID()]);
    for (const unknown of [id, 'nope']) {
      expect((await staff('get', `/${unknown}/movements`)).status).toBe(404);
      expect((await request(app()).get(`/api/v1/gift-cards/${unknown}`)).status).toBe(404);
    }
  });

  it('needs growth.manage, and a CSRF token to sell', async () => {
    const waiter = await identity.signStaff(['orders.read']);
    for (const [method, path] of [
      ['get', ''],
      ['get', `/${ORDER}/movements`],
      ['post', '/issue'],
    ] as const) {
      expect((await staff(method, path, waiter)).status).toBe(403);
      expect((await request(app())[method](`/api/v1/gift-cards${path}`)).status).toBe(401);
    }
    expect((await issue().set('X-CSRF-Token', 'other')).status).toBe(403);
  });
});

it('limits buying and trying codes apart', async () => {
  const refuse: RequestHandler = (_req, res) => void res.status(429).end();
  const pass: RequestHandler = (_req, _res, next) => next();
  const status = async (limits: { buy: RequestHandler; code: RequestHandler }, path: string) =>
    (await request(app(limits)).post(`/api/v1/gift-cards${path}`).send({})).status;
  for (const path of ['/balance', '/redeem']) expect(await status({ buy: pass, code: refuse }, path)).toBe(429);
  expect(await status({ buy: refuse, code: pass }, '')).toBe(429);
  expect(await status({ buy: pass, code: refuse }, '')).toBe(400);
});

it('deletes the unpaid cards after 30 days and leaves the expired ones as they are', async () => {
  await buy();
  const { id } = (await issue({ recipient_email: 'ana@example.com', message: 'Hola' })).body as { id: string };
  const rows = async () =>
    (await db.pool.query<RowDataPacket[]>('SELECT id, recipient_email, message FROM gift_cards'))[0];
  now = new Date(START.getTime() + 30 * DAY_MS);
  await services().giftCards.forgetOld();
  expect(await rows()).toHaveLength(2);
  now = new Date(now.getTime() + 1);
  await services().giftCards.forgetOld();
  expect(await rows()).toEqual([{ id, recipient_email: 'ana@example.com', message: 'Hola' }]);
  now = new Date('2028-12-24T12:00:00.001Z');
  await services().giftCards.forgetOld();
  expect(await rows()).toEqual([{ id, recipient_email: 'ana@example.com', message: 'Hola' }]);
});
