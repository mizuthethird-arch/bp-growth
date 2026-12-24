const TIMEOUT_MS = 10_000;

export type ReviewAnswer = 'sent' | 'no_consent' | 'failed';
export type AskForReview = (orderId: string, reviewUrl: string) => Promise<ReviewAnswer>;

export interface NotifyClientOptions {
  notifyUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

export interface GiftCardMail {
  to: string;
  locale: 'es' | 'gl';
  code: string;
  amount_cents: number;
  message: string;
  expires_at: Date;
}
/** True when bp-notify took the mail. */
export type SendGiftCard = (mail: GiftCardMail) => Promise<boolean>;

const euros = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const day = new Intl.DateTimeFormat('es-ES', { dateStyle: 'short', timeZone: 'Europe/Madrid' });

/** Mails the code of a gift card through bp-notify. */
export function createGiftCardMailer({ notifyUrl, getServiceToken }: NotifyClientOptions): SendGiftCard {
  return async ({ to, locale, code, message, ...card }) => {
    const variables = {
      code,
      message,
      amount: euros.format(card.amount_cents / 100),
      expires_on: day.format(card.expires_at),
    };
    try {
      const response = await fetch(`${notifyUrl}/internal/notifications`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await getServiceToken('notifications.send')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ template: 'gift_card', channel: 'email', to, locale, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
}

/** Asks bp-notify to mail the review link to the customer of an order. bp-notify knows the address and the consent. */
export function createNotifyClient({ notifyUrl, getServiceToken }: NotifyClientOptions): AskForReview {
  return async (orderId, reviewUrl) => {
    try {
      const response = await fetch(`${notifyUrl}/internal/review-messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await getServiceToken('messages.review')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ order_id: orderId, review_url: reviewUrl }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 409) return 'no_consent';
      return response.ok ? 'sent' : 'failed';
    } catch {
      return 'failed';
    }
  };
}
