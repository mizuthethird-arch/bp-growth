import { createOutbox, withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { addStamp, removeStamp } from '../domain/stamps.js';
import {
  addLedgerLine,
  cardOfCustomer,
  cardOfStampedOrder,
  lockCard,
  lockCardOfCustomer,
  readProgram,
  saveBalance,
  saveProgram,
  type Card,
  type Program,
} from '../infrastructure/loyalty.repository.js';

export interface LoyaltyCardBody {
  card_id: string | null;
  stamps: number;
  stamps_required: number;
  rewards_available: number;
  reward_label: string;
  active: boolean;
}

export interface LoyaltyService {
  cardOf(venueId: string, customerId: string): Promise<LoyaltyCardBody>;
  setProgram(venueId: string, program: Program): Promise<Program>;
  /** Uses one reward of the card. */
  redeem(venueId: string, cardId: string, staffId: string): Promise<LoyaltyCardBody | 'not_found' | 'already_redeemed'>;
  /** Adds the stamp of a collected order of an account holder, once per order. Guests get no stamp. */
  onCollected(
    tx: PoolConnection,
    venueId: string,
    data: { order_id: string; customer_id: string | null },
  ): Promise<void>;
  /** Takes back the stamp of an order cancelled after it was collected, once. */
  onCancelled(tx: PoolConnection, venueId: string, data: { order_id: string }): Promise<void>;
}

const bodyOf = (card: Card | null, program: Program): LoyaltyCardBody => ({
  card_id: card?.id ?? null,
  stamps: card?.stamps ?? 0,
  stamps_required: program.stamps_required,
  rewards_available: card?.rewards_available ?? 0,
  reward_label: program.reward_label,
  active: program.active,
});

/** The stamp card of account holders: every stamps_required collected orders give one reward, redeemed at the bar. */
export function createLoyaltyService(deps: { pool: DbPool }): LoyaltyService {
  const { pool } = deps;

  return {
    async cardOf(venueId, customerId) {
      return bodyOf(await cardOfCustomer(pool, venueId, customerId), await readProgram(pool, venueId));
    },

    async setProgram(venueId, program) {
      await saveProgram(pool, venueId, program);
      return readProgram(pool, venueId);
    },

    redeem(venueId, cardId, staffId) {
      return withTransaction(pool, async (tx) => {
        const card = await lockCard(tx, venueId, cardId);
        if (card === null) return 'not_found';
        if (card.rewards_available === 0) return 'already_redeemed';
        const balance = { stamps: card.stamps, rewards_available: card.rewards_available - 1 };
        await saveBalance(tx, card.id, balance);
        await addLedgerLine(tx, { card_id: card.id, order_id: null, kind: 'redeem', staff_id: staffId });
        return bodyOf({ ...card, ...balance }, await readProgram(tx, venueId));
      });
    },

    async onCollected(tx, venueId, data) {
      if (data.customer_id === null) return;
      const program = await readProgram(tx, venueId);
      if (!program.active) return;
      const card = await lockCardOfCustomer(tx, venueId, data.customer_id);
      const first = await addLedgerLine(tx, {
        card_id: card.id,
        order_id: data.order_id,
        kind: 'stamp',
        staff_id: null,
      });
      if (!first) return;
      const balance = addStamp(card, program.stamps_required);
      await saveBalance(tx, card.id, balance);
      await createOutbox({ producer: 'growth', venueId }).enqueue(tx, 'loyalty.stamp_added', {
        customer_id: card.customer_id,
        card_id: card.id,
        stamps: balance.stamps,
        rewards_available: balance.rewards_available,
      });
    },

    async onCancelled(tx, venueId, data) {
      const cardId = await cardOfStampedOrder(tx, data.order_id);
      if (cardId === null) return;
      const card = await lockCard(tx, venueId, cardId);
      if (card === null) return;
      const first = await addLedgerLine(tx, {
        card_id: card.id,
        order_id: data.order_id,
        kind: 'reversal',
        staff_id: null,
      });
      if (!first) return;
      const program = await readProgram(tx, venueId);
      await saveBalance(tx, card.id, removeStamp(card, program.stamps_required));
    },
  };
}
