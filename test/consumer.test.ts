import { createHash, randomUUID } from 'node:crypto';
import { createBroker, type Broker, type Consumer } from '@barpraza/service-kit';
import {
  expectEventMatches,
  startMysql,
  startRabbit,
  type MysqlHandle,
  type RabbitHandle,
  type TestDatabase,
} from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFeedbackService } from '../src/application/feedback.service.js';
import { createLoyaltyService } from '../src/application/loyalty.service.js';
import { createPromotionsService } from '../src/application/promotions.service.js';
import { consumeOrders, GROWTH_BINDINGS, GROWTH_QUEUE } from '../src/consumers/loyalty.consumer.js';
import { noReviews, VENUE_ID } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';

let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
let broker: Broker;
let consumer: Consumer;
let feedback: ReturnType<typeof createFeedbackService>;
const onError = vi.fn();
const onPaid = vi.fn(() => Promise.resolve());
const onRefunded = vi.fn(() => Promise.resolve());

beforeAll(async () => {
  mysql = await startMysql();
  rabbit = await startRabbit();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  broker = createBroker(rabbit.url, { declareExchanges: true });
  feedback = createFeedbackService({ pool: db.pool, reviewRequests: noReviews });
  consumer = await consumeOrders({
    broker,
    pool: db.pool,
    loyalty: createLoyaltyService({ pool: db.pool }),
    promotions: createPromotionsService({ pool: db.pool }),
    feedback,
    giftCards: { onPaid },
    redemptions: { onRefunded },
    onError,
  });
});

afterAll(async () => {
  await consumer.stop();
  await broker.close();
  await rabbit.stop();
  await db.drop();
  await mysql.stop();
});

const envelope = (type: string, data: Record<string, unknown>, producer = 'ordering') => ({
  id: randomUUID(),
  type,
  occurred_at: new Date().toISOString(),
  producer,
  venue_id: VENUE_ID,
  data,
});

async function publish(event: { id: string; type: string }): Promise<void> {
  expectEventMatches(event, event.type);
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', event.type, Buffer.from(JSON.stringify(event)), {
    persistent: true,
    messageId: event.id,
    contentType: 'application/json',
  });
  await channel.waitForConfirms();
  await channel.close();
}

async function stamps(): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT stamps FROM loyalty_cards WHERE customer_id = ?', [ANA]);
  return Number(rows[0]?.['stamps'] ?? 0);
}

describe('the growth.events consumer', () => {
  it('listens to created, collected and cancelled orders on its own queue', () => {
    expect(GROWTH_QUEUE).toBe('growth.events');
    expect(GROWTH_BINDINGS).toEqual([
      'order.collected',
      'order.cancelled',
      'order.created',
      'gift_card.paid',
      'payment.refunded',
      'customer.erasure_requested',
    ]);
  });

  it('adds a stamp for order.collected once, even when the message comes twice, and takes it back on order.cancelled', async () => {
    const order = randomUUID();
    const event = envelope('order.collected', { order_id: order, customer_id: ANA, total_cents: 1200 });
    await publish(event);
    await publish(event);
    await vi.waitFor(async () => expect(await stamps()).toBe(1), { timeout: 10_000 });
    await publish(envelope('order.collected', { order_id: randomUUID(), customer_id: ANA, total_cents: 800 }));
    await vi.waitFor(async () => expect(await stamps()).toBe(2), { timeout: 10_000 });
    await publish(envelope('order.cancelled', { order_id: order, reason: 'staff', cancelled_by: null }));
    await vi.waitFor(async () => expect(await stamps()).toBe(1), { timeout: 10_000 });
    expect(onError).not.toHaveBeenCalled();
  });

  it('passes on the payment of a gift card and the refunds, once each', async () => {
    const card = randomUUID();
    const refund = {
      refund_id: randomUUID(),
      payment_id: randomUUID(),
      order_id: randomUUID(),
      method: 'gift_card',
      amount_cents: 900,
    };
    const paid = envelope(
      'gift_card.paid',
      { gift_card_id: card, payment_id: randomUUID(), amount_cents: 3000 },
      'payments',
    );
    await publish(paid);
    await publish(paid);
    await publish(envelope('payment.refunded', refund, 'payments'));
    await vi.waitFor(() => expect(onRefunded).toHaveBeenCalledExactlyOnceWith(expect.anything(), refund), {
      timeout: 10_000,
    });
    expect(onPaid).toHaveBeenCalledExactlyOnceWith(expect.anything(), card);
  });

  it('forgets a customer who asks for it and answers erasure.done', async () => {
    const customer_id = randomUUID();
    const request_id = randomUUID();
    await publish(envelope('order.collected', { order_id: randomUUID(), customer_id, total_cents: 500 }));
    const cards = async () => {
      const [rows] = await db.pool.query<RowDataPacket[]>('SELECT 1 FROM loyalty_cards WHERE customer_id = ?', [
        customer_id,
      ]);
      return rows.length;
    };
    await vi.waitFor(async () => expect(await cards()).toBe(1), { timeout: 10_000 });
    const due_at = new Date().toISOString();
    await publish(
      envelope('customer.erasure_requested', { customer_id, request_id, due_at, order_ids: [] }, 'customers'),
    );
    await vi.waitFor(async () => expect(await cards()).toBe(0), { timeout: 10_000 });
    const [replies] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'erasure.done'");
    expect(replies.map((row) => (row['payload'] as { data: object }).data)).toEqual([
      { request_id, service: 'growth' },
    ]);
  });

  it('gives no stamp to a guest order', async () => {
    await publish(envelope('order.collected', { order_id: randomUUID(), customer_id: null, total_cents: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM loyalty_cards');
    expect(Number(rows[0]?.['n'])).toBe(1);
  });

  it('counts the redemption of order.created once, and nothing for an order without a code', async () => {
    const promotion = randomUUID();
    await db.pool.query("INSERT INTO promotions (id, venue_id, code, kind, value) VALUES (?, ?, 'BUS', 'fixed', 100)", [
      promotion,
      VENUE_ID,
    ]);
    const order = randomUUID();
    const event = envelope('order.created', {
      order_id: order,
      number: 1,
      channel: 'app',
      pickup_at: '2026-12-21T12:00:00.000Z',
      customer_id: ANA,
      promotion_id: promotion,
      discount_cents: 100,
      total_cents: 900,
    });
    await publish(event);
    await publish(event);
    await publish(
      envelope('order.created', {
        order_id: randomUUID(),
        number: 2,
        channel: 'app',
        pickup_at: '2026-12-21T12:00:00.000Z',
        total_cents: 500,
      }),
    );
    const count = async () => {
      const [rows] = await db.pool.query<RowDataPacket[]>(
        'SELECT COUNT(*) AS n FROM promotion_redemptions WHERE promotion_id = ?',
        [promotion],
      );
      return Number(rows[0]?.['n']);
    };
    await vi.waitFor(async () => expect(await count()).toBe(1), { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await count()).toBe(1);
  });

  it.each([
    ['created then collected', ['order.created', 'order.collected']],
    ['collected then created', ['order.collected', 'order.created']],
  ])('opens the rating of a guest order that is %s, even when each message comes twice', async (_name, types) => {
    const order = randomUUID();
    const token = 'a'.repeat(32);
    const data: Record<string, Record<string, unknown>> = {
      'order.created': {
        order_id: order,
        number: 44,
        channel: 'app',
        pickup_at: '2026-12-21T12:00:00.000Z',
        total_cents: 500,
        tracking_token_hash: createHash('sha256').update(token).digest('hex'),
      },
      'order.collected': { order_id: order, customer_id: null, total_cents: 500 },
    };
    for (const type of types) {
      const event = envelope(type, data[type] ?? {});
      await publish(event);
      await publish(event);
    }
    await vi.waitFor(
      async () => {
        await feedback.rate(order, token, { rating: 5, comment: null });
        expect((await feedback.list(VENUE_ID, { cursor: null, limit: 100 })).items).toContainEqual(
          expect.objectContaining({ order_id: order, order_number: 44, rating: 5 }),
        );
      },
      { timeout: 10_000 },
    );
    expect(onError).not.toHaveBeenCalled();
  });
});
