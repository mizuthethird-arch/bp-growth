import { createHash, randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { codeOf, expiryOf, hashOfCode, startOfMonth, statusOf, type GiftCardStatus } from '../domain/gift-card.js';
import {
  activateCard,
  claimDueMails,
  deleteUnpaidCard,
  deleteUnpaidCards,
  findCard,
  findCardByCode,
  listMovements,
  lockCard,
  readBoard,
  saveCard,
  saveMail,
  saveMovement,
  type GiftCardRow,
} from '../infrastructure/gift-cards.repository.js';
import type { SendGiftCard } from '../infrastructure/notify-client.js';
import { errorCodeOf, type CallPayments } from '../infrastructure/payments-client.js';

const MINUTE_MS = 60_000;
const HOLD_MS = 2 * MINUTE_MS;
const RETRY_MINUTES = [1, 5, 30, 120];
const UNPAID_DAYS = 30;

export interface NewCard {
  amount_cents: number;
  recipient_email?: string | undefined;
  message?: string | undefined;
  locale: 'es' | 'gl';
}

export interface Seller {
  staff_id: string;
  staff_name: string;
  method: 'cash' | 'card_terminal';
}

export interface GiftCardsDeps {
  pool: DbPool;
  venueId: string;
  codeSecret: string;
  payments: CallPayments;
  sendMail: SendGiftCard;
  now?: () => Date;
}

/** Sells gift cards online and at the bar, mails their codes and reads their state. The code is never stored. */
export function createGiftCardsService(deps: GiftCardsDeps) {
  const { pool, venueId, payments } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const inMs = (ms: number) => new Date(now().getTime() + ms);

  /** The same request (key and body) always gets the same card. */
  function newCard(requestKey: string, card: NewCard): Promise<GiftCardRow> {
    const id = randomUUID();
    const code = codeOf(deps.codeSecret, id);
    const request = JSON.stringify([requestKey, card]);
    return saveCard(pool, {
      id,
      venue_id: venueId,
      request_hash: createHash('sha256').update(request).digest('hex'),
      code_hash: hashOfCode(code),
      last4: code.slice(-4),
      amount_cents: card.amount_cents,
      recipient_email: card.recipient_email ?? null,
      message: card.message ?? '',
      locale: card.locale,
      created_at: now(),
    });
  }

  async function activate(tx: PoolConnection, id: string): Promise<GiftCardRow> {
    const card = await lockCard(tx, id);
    if (card === null) throw new Error(`Payment of unknown gift card ${id}`);
    if (card.paid_at !== null) return card;
    const expires_at = expiryOf(now());
    await activateCard(tx, id, now(), expires_at);
    await saveMovement(tx, {
      id: randomUUID(),
      gift_card_id: id,
      kind: 'issue',
      amount_cents: card.amount_cents,
      order_id: null,
      created_at: now(),
    });
    return { ...card, expires_at };
  }

  async function mail(card: GiftCardRow): Promise<void> {
    const isSent = await deps.sendMail({
      to: String(card.recipient_email),
      locale: card.locale,
      code: codeOf(deps.codeSecret, card.id),
      amount_cents: card.amount_cents,
      message: card.message,
      expires_at: card.expires_at as Date,
    });
    if (isSent) return void (await saveMail(pool, card.id, 0, null));
    const wait = RETRY_MINUTES[card.mail_failures];
    await saveMail(pool, card.id, 1, wait === undefined ? null : inMs(wait * MINUTE_MS));
  }

  return {
    /** Opens the payment page of a new card. */
    async buy(requestKey: string, input: NewCard) {
      const card = await newCard(`web:${requestKey}`, input);
      const answer = await payments(`gift-cards/${card.id}/session`, { amount_cents: card.amount_cents });
      if (answer?.status === 201) return { id: card.id, redirect_url: String(answer.body['redirect_url']) };
      return errorCodeOf(answer) === 'online_payments_off' ? 'online_payments_off' : 'payments_unavailable';
    },

    /** Sells a card at the bar. The card works only once the sale is in the shift. */
    async issue(requestKey: string, input: NewCard, seller: Seller) {
      const card = await newCard(`staff:${seller.staff_id}:${seller.method}:${requestKey}`, input);
      if (card.paid_at === null) {
        const answer = await payments(`gift-cards/${card.id}/sale`, { ...seller, amount_cents: card.amount_cents });
        if (errorCodeOf(answer) === 'no_open_shift') {
          await deleteUnpaidCard(pool, card.id);
          return 'no_open_shift';
        }
        if (answer?.status !== 204) return 'payments_unavailable';
      }
      const active = await withTransaction(pool, (tx) => activate(tx, card.id));
      return {
        id: card.id,
        code: codeOf(deps.codeSecret, card.id),
        amount_cents: card.amount_cents,
        expires_at: active.expires_at,
      };
    },

    /** The provider took the money of an online purchase. */
    async onPaid(tx: PoolConnection, cardId: string): Promise<void> {
      await activate(tx, cardId);
    },

    async state(id: string): Promise<{ id: string; status: GiftCardStatus; amount_cents: number } | null> {
      const card = await findCard(pool, id);
      if (card?.venue_id !== venueId) return null;
      return { id, status: statusOf(card, now()), amount_cents: card.amount_cents };
    },

    async balance(code: string) {
      const card = await findCardByCode(pool, venueId, hashOfCode(code));
      if (card === null || ['pending', 'expired'].includes(statusOf(card, now()))) return null;
      return { last4: card.last4, balance_cents: card.balance_cents, expires_at: card.expires_at };
    },

    async board(staffVenueId: string) {
      const { cards, uses, sold, redeemed, live_balance_cents } = await readBoard(
        pool,
        staffVenueId,
        now(),
        startOfMonth(now()),
      );
      return {
        live_balance_cents,
        sold_month: sold,
        redeemed_month: redeemed,
        items: cards.map((card) => ({
          id: card.id,
          last4: card.last4,
          amount_cents: card.amount_cents,
          balance_cents: card.balance_cents,
          recipient_email: card.recipient_email,
          expires_at: card.expires_at,
          status: statusOf(card, now()),
        })),
        redemptions: uses,
      };
    },

    async movements(staffVenueId: string, id: string) {
      const card = await findCard(pool, id);
      return card?.venue_id === staffVenueId ? { items: await listMovements(pool, id) } : null;
    },

    async sendDueMails(): Promise<void> {
      const due = await withTransaction(pool, (tx) => claimDueMails(tx, now(), inMs(HOLD_MS)));
      for (const card of due) await mail(card);
    },

    forgetOld: () => deleteUnpaidCards(pool, inMs(-UNPAID_DAYS * 24 * 60 * MINUTE_MS)),
  };
}

export type GiftCardsService = ReturnType<typeof createGiftCardsService>;
