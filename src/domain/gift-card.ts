import { createHash, createHmac } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VALID_YEARS = 2;

export type GiftCardStatus = 'pending' | 'active' | 'spent' | 'expired';

/** The code of a card, 80 random-looking bits made from its id and the secret, so it never has to be stored. */
export function codeOf(secret: string, cardId: string): string {
  const bytes = createHmac('sha256', secret).update(cardId).digest().subarray(0, 16);
  const characters = [...bytes].map((byte) => ALPHABET.charAt(byte % ALPHABET.length)).join('');
  return ['BPRZ', ...(characters.match(/.{4}/g) as string[])].join('-');
}

/** Spaces, dashes and case do not matter. */
export const hashOfCode = (code: string): string =>
  createHash('sha256').update(code.replace(/[\s-]/g, '').toUpperCase()).digest('hex');

export function expiryOf(paidAt: Date): Date {
  const expiry = new Date(paidAt);
  expiry.setUTCFullYear(expiry.getUTCFullYear() + VALID_YEARS);
  return expiry;
}

export function statusOf(card: { expires_at: Date | null; balance_cents: number }, now: Date): GiftCardStatus {
  if (card.expires_at === null) return 'pending';
  if (card.expires_at <= now) return 'expired';
  return card.balance_cents === 0 ? 'spent' : 'active';
}

const madrid = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', ...options });

/** The first instant of the month in Madrid. */
export function startOfMonth(now: Date): Date {
  const first = new Date(`${madrid({ year: 'numeric', month: '2-digit' }).format(now)}-01T00:00:00Z`);
  const hours = Number(madrid({ hour: '2-digit', hourCycle: 'h23' }).format(first));
  return new Date(first.getTime() - hours * 3_600_000);
}
