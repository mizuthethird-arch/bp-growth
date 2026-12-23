import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFeedbackService } from '../src/application/feedback.service.js';
import { createReviewRequestsService } from '../src/application/review-requests.service.js';
import type { AskForReview } from '../src/infrastructure/notify-client.js';
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const PATH = '/api/v1/review-requests/send';
const URL = 'https://search.google.com/local/writereview?placeid=dev';
const START = new Date('2026-12-23T12:00:00.000Z');
const ANA = '33333333-3333-4333-8333-333333333333';
const DAY_MINUTES = 24 * 60;

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let now: Date;
let isOn: boolean;
const ask = vi.fn<AskForReview>();

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of ['review_requests', 'feedback', 'feedback_orders', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  now = START;
  isOn = true;
  ask.mockReset().mockResolvedValue('sent');
});

const reviews = () =>
  createReviewRequestsService({
    pool: db.pool,
    isEnabled: () => Promise.resolve(isOn),
    ask,
    reviewUrl: URL,
    now: () => now,
  });
const feedback = () => createFeedbackService({ pool: db.pool, reviewRequests: reviews() });
const wait = (minutes: number) => {
  now = new Date(now.getTime() + minutes * 60_000);
};

async function rate(rating: number, customerId: string | null = ANA) {
  const order_id = randomUUID();
  const token = randomBytes(16).toString('hex');
  const tracking_token_hash = createHash('sha256').update(token).digest('hex');
  await withTransaction(db.pool, async (tx) => {
    await feedback().onOrderCreated(tx, VENUE_ID, {
      order_id,
      number: 44,
      tracking_token_hash,
      customer_id: customerId,
    });
    await feedback().onOrderCollected(tx, VENUE_ID, { order_id });
  });
  const rated = await feedback().rate(order_id, token, { rating, comment: null });
  if (typeof rated === 'string') throw new Error(rated);
  return rated;
}
const statuses = async () =>
  (await feedback().list(VENUE_ID, { cursor: null, limit: 50 })).items.map((item) => item.review_request);

describe('after a rating', () => {
  it('asks once after a 5', async () => {
    const rated = await rate(5);
    expect(await statuses()).toEqual(['pending']);
    await reviews().sendDue();
    await reviews().sendDue();
    expect(ask.mock.calls).toEqual([[rated.order_id, URL]]);
    expect(await statuses()).toEqual(['sent']);
  });

  it('asks nobody after a 4, for a guest or while the feature is off', async () => {
    await rate(4);
    await rate(5, null);
    isOn = false;
    await rate(5);
    expect(await statuses()).toEqual([null, null, null]);
  });

  it('asks the same customer again only after 90 days', async () => {
    await rate(5);
    await reviews().sendDue();
    wait(90 * DAY_MINUTES - 1);
    await rate(5);
    await reviews().sendDue();
    expect(ask).toHaveBeenCalledOnce();
    wait(2);
    await rate(5);
    await reviews().sendDue();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('keeps the requests while the feature is off', async () => {
    await rate(5);
    isOn = false;
    await reviews().sendDue();
    expect(ask).not.toHaveBeenCalled();
    isOn = true;
    await reviews().sendDue();
    expect(ask).toHaveBeenCalledOnce();
  });

  it('notes a customer without the consent and does not try again', async () => {
    ask.mockResolvedValue('no_consent');
    await rate(5);
    await reviews().sendDue();
    wait(DAY_MINUTES);
    await reviews().sendDue();
    expect(ask).toHaveBeenCalledOnce();
    expect(await statuses()).toEqual(['no_consent']);
  });

  it('tries again after 1, 5 and 30 minutes and then stops', async () => {
    ask.mockResolvedValue('failed');
    await rate(5);
    for (const minutes of [0, 1, 5, 30]) {
      wait(minutes);
      await reviews().sendDue();
      await reviews().sendDue();
    }
    expect(ask).toHaveBeenCalledTimes(4);
    expect(await statuses()).toEqual(['failed']);
    wait(DAY_MINUTES);
    await reviews().sendDue();
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it('does not send a request twice when two workers run', async () => {
    await rate(5);
    await Promise.all([reviews().sendDue(), reviews().sendDue()]);
    expect(ask).toHaveBeenCalledOnce();
  });
});

describe('POST /review-requests/send', () => {
  const send = async (body: object, permission = 'growth.manage', headers: Record<string, string> = {}) =>
    request(testApp(identity, db.pool, undefined, undefined, reviews()))
      .post(PATH)
      .set({ Origin: ORIGIN, 'X-CSRF-Token': CSRF, ...headers })
      .set('Cookie', `__Host-bp_s_at=${await identity.signStaff([permission])}; __Host-bp_csrf=${CSRF}`)
      .send(body);

  it('asks by hand after a 4 and matches the contract', async () => {
    const { id } = await rate(4);
    const res = await send({ feedback_id: id });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ feedback_id: id, status: 'sent', sent_at: START.toISOString() });
    expectMatchesOpenApi(res, 'growth', 'postReviewRequestsSend');
  });

  it('answers pending when the mail fails, and staff can ask again once it gave up', async () => {
    const { id } = await rate(4);
    ask.mockResolvedValue('failed');
    expect((await send({ feedback_id: id })).body).toEqual({ feedback_id: id, status: 'pending', sent_at: null });
    expect((await send({ feedback_id: id })).body.error.code).toBe('already_requested');
    for (const minutes of [1, 5, 30]) {
      wait(minutes);
      await reviews().sendDue();
    }
    expect(await statuses()).toEqual(['failed']);
    ask.mockResolvedValue('sent');
    expect((await send({ feedback_id: id })).body.status).toBe('sent');
  });

  it('sends one mail when two people press at once', async () => {
    const { id } = await rate(4);
    const codes = (await Promise.all([send({ feedback_id: id }), send({ feedback_id: id })])).map((res) => res.status);
    expect(codes.sort()).toEqual([200, 409]);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('refuses what cannot be asked', async () => {
    const low = await rate(3);
    const guest = await rate(5, null);
    const refused = async (id: string) => {
      const res = await send({ feedback_id: id });
      return [res.status, res.body.error.code];
    };
    expect(await refused(randomUUID())).toEqual([404, 'not_found']);
    expect(await refused(low.id)).toEqual([409, 'rating_too_low']);
    expect(await refused(guest.id)).toEqual([409, 'no_consent']);
    const good = await rate(4);
    ask.mockResolvedValue('no_consent');
    expect(await refused(good.id)).toEqual([409, 'no_consent']);
    isOn = false;
    expect(await refused(good.id)).toEqual([409, 'feature_disabled']);
  });

  it('refuses a wrong body, a missing permission and a missing CSRF token', async () => {
    expect((await send({ feedback_id: 'nope' })).status).toBe(400);
    expect((await send({ feedback_id: randomUUID(), more: 1 })).status).toBe(400);
    expect((await send({ feedback_id: randomUUID() }, 'reports.view')).status).toBe(403);
    expect((await send({ feedback_id: randomUUID() }, 'growth.manage', { 'X-CSRF-Token': 'other' })).status).toBe(403);
  });
});
