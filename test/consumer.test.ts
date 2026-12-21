import { randomUUID } from 'node:crypto';
import { createBroker, type Broker, type Consumer } from '@barpraza/service-kit';
import { startMysql, startRabbit, type MysqlHandle, type RabbitHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLoyaltyService } from '../src/application/loyalty.service.js';
import { consumeOrders, GROWTH_BINDINGS, GROWTH_QUEUE } from '../src/consumers/loyalty.consumer.js';
import { VENUE_ID } from './helpers.js';

const ANA = '55555555-5555-4555-8555-555555555551';

let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
let broker: Broker;
let consumer: Consumer;
const onError = vi.fn();

beforeAll(async () => {
  mysql = await startMysql();
  rabbit = await startRabbit();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  broker = createBroker(rabbit.url, { declareExchanges: true });
  consumer = await consumeOrders({ broker, pool: db.pool, loyalty: createLoyaltyService({ pool: db.pool }), onError });
});

afterAll(async () => {
  await consumer.stop();
  await broker.close();
  await rabbit.stop();
  await db.drop();
  await mysql.stop();
});

const envelope = (type: string, data: Record<string, unknown>) => ({
  id: randomUUID(),
  type,
  occurred_at: new Date().toISOString(),
  producer: 'ordering',
  venue_id: VENUE_ID,
  data,
});

async function publish(event: { id: string; type: string }): Promise<void> {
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
  it('listens to collected and cancelled orders on its own queue', () => {
    expect(GROWTH_QUEUE).toBe('growth.events');
    expect(GROWTH_BINDINGS).toEqual(['order.collected', 'order.cancelled']);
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

  it('gives no stamp to a guest order', async () => {
    await publish(envelope('order.collected', { order_id: randomUUID(), customer_id: null, total_cents: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM loyalty_cards');
    expect(Number(rows[0]?.['n'])).toBe(1);
  });
});
