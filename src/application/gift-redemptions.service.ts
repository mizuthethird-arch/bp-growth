import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { hashOfCode, statusOf } from '../domain/gift-card.js';
import {
  addToBalance,
  deleteRedemption,
  findCard,
  findCardByCode,
  findRedemption,
  findRedemptionById,
  finishRedemption,
  listOpenRedemptions,
  lockCard,
  saveMovement,
  saveRedemption,
  setBusyUntil,
  type RedemptionRow,
} from '../infrastructure/gift-cards.repository.js';
import { errorCodeOf, type CallPayments, type PaymentsAnswer } from '../infrastructure/payments-client.js';

/** Longer than a call to bp-payments, so nobody else asks for the same payment meanwhile. */
const BUSY_MS = 60_000;
const ORDER_REFUSALS = ['not_found', 'nothing_to_pay', 'order_cancelled', 'split_open'] as const;

type OrderRefusal = (typeof ORDER_REFUSALS)[number];
export type RedeemRefusal = OrderRefusal | 'gift_card_invalid' | 'gift_card_spent' | 'payments_unavailable';

export interface Redemption {
  payment_id: string;
  amount_cents: number;
  balance_cents: number;
  left_to_pay_cents: number;
}

export interface GiftRedemptionsDeps {
  pool: DbPool;
  venueId: string;
  payments: CallPayments;
  now?: () => Date;
}

/**
 * Pays orders with gift cards. The balance is held first, then bp-payments records the payment, and then the part
 * that was not needed goes back to the card. When bp-payments does not answer the money stays held and the same
 * payment is asked again, so it is never taken twice.
 */
export function createGiftRedemptionsService({ pool, venueId, payments, ...deps }: GiftRedemptionsDeps) {
  const now = deps.now ?? ((): Date => new Date());
  const busyUntil = () => new Date(now().getTime() + BUSY_MS);

  const isFree = (row: RedemptionRow) => row.left_to_pay_cents === null && row.busy_until <= now();

  /** Finds the redemption of an order, and takes it over when its payment got no answer before. */
  async function takeOver(tx: PoolConnection, cardId: string, orderId: string): Promise<RedemptionRow | null> {
    await lockCard(tx, cardId);
    const redemption = await findRedemption(tx, cardId, orderId);
    if (redemption !== null && isFree(redemption)) await setBusyUntil(tx, redemption.id, busyUntil());
    return redemption;
  }

  /** Holds the whole balance for the order. Null when nothing is left on the card. */
  async function hold(tx: PoolConnection, cardId: string, orderId: string): Promise<RedemptionRow | null> {
    const known = await takeOver(tx, cardId, orderId);
    if (known !== null) return known;
    const balance = Number((await lockCard(tx, cardId))?.balance_cents);
    if (balance === 0) return null;
    const redemption = {
      id: randomUUID(),
      gift_card_id: cardId,
      order_id: orderId,
      amount_cents: balance,
      left_to_pay_cents: null,
      created_at: now(),
      busy_until: now(),
    };
    await saveRedemption(tx, { ...redemption, busy_until: busyUntil() });
    await addToBalance(tx, cardId, -balance);
    return redemption;
  }

  async function finish(held: RedemptionRow, answer: PaymentsAnswer): Promise<void> {
    await withTransaction(pool, async (tx) => {
      await lockCard(tx, held.gift_card_id);
      if (answer.status !== 201) {
        await addToBalance(tx, held.gift_card_id, held.amount_cents);
        await deleteRedemption(tx, held.id);
        return;
      }
      const paid = Number(answer.body['amount_cents']);
      await addToBalance(tx, held.gift_card_id, held.amount_cents - paid);
      await finishRedemption(tx, held.id, paid, Number(answer.body['left_to_pay_cents']));
      await saveMovement(tx, {
        id: held.id,
        gift_card_id: held.gift_card_id,
        kind: 'redeem',
        amount_cents: -paid,
        order_id: held.order_id,
        created_at: now(),
      });
    });
  }

  /** Asks bp-payments for the payment of a held redemption. Null when it was recorded. */
  async function pay(held: RedemptionRow): Promise<OrderRefusal | 'payments_unavailable' | null> {
    const input = { payment_id: held.id, max_cents: held.amount_cents };
    const answer = await payments(`orders/${held.order_id}/gift-payments`, input);
    const code = errorCodeOf(answer);
    if (answer === null || (answer.status >= 500 && code !== 'order_total_unavailable')) {
      await setBusyUntil(pool, held.id, now());
      return 'payments_unavailable';
    }
    await finish(held, answer);
    if (answer.status === 201) return null;
    return ORDER_REFUSALS.find((refusal) => refusal === code) ?? 'payments_unavailable';
  }

  return {
    async redeem(code: string, orderId: string): Promise<Redemption | RedeemRefusal> {
      const card = await findCardByCode(pool, venueId, hashOfCode(code));
      if (card === null || ['pending', 'expired'].includes(statusOf(card, now()))) return 'gift_card_invalid';
      const held = await withTransaction(pool, (tx) => hold(tx, card.id, orderId));
      if (held === null) return 'gift_card_spent';
      if (held.left_to_pay_cents === null) {
        if (!isFree(held)) return 'payments_unavailable';
        const refusal = await pay(held);
        if (refusal !== null) return refusal;
      }
      const done = (await findRedemptionById(pool, held.id)) as RedemptionRow;
      return {
        payment_id: done.id,
        amount_cents: done.amount_cents,
        balance_cents: Number((await findCard(pool, card.id))?.balance_cents),
        left_to_pay_cents: Number(done.left_to_pay_cents),
      };
    },

    /** Asks again for the payments that got no answer. */
    async retryOpen(): Promise<void> {
      for (const { gift_card_id, order_id } of await listOpenRedemptions(pool, now())) {
        const held = await withTransaction(pool, (tx) => takeOver(tx, gift_card_id, order_id));
        if (held !== null && isFree(held)) await pay(held);
      }
    },

    /** Puts refunded money back on the card. */
    async onRefunded(
      tx: PoolConnection,
      refund: { refund_id: string; payment_id: string; order_id: string; method: string; amount_cents: number },
    ): Promise<void> {
      if (refund.method !== 'gift_card') return;
      const redemption = await findRedemptionById(tx, refund.payment_id);
      if (redemption === null || redemption.left_to_pay_cents === null) {
        throw new Error(`Refund of an unknown gift card payment ${refund.payment_id}`);
      }
      await lockCard(tx, redemption.gift_card_id);
      const isNew = await saveMovement(tx, {
        id: refund.refund_id,
        gift_card_id: redemption.gift_card_id,
        kind: 'refund',
        amount_cents: refund.amount_cents,
        order_id: refund.order_id,
        created_at: now(),
      });
      if (isNew) await addToBalance(tx, redemption.gift_card_id, refund.amount_cents);
    },
  };
}

export type GiftRedemptionsService = ReturnType<typeof createGiftRedemptionsService>;
