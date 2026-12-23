const TIMEOUT_MS = 10_000;

export type ReviewAnswer = 'sent' | 'no_consent' | 'failed';
export type AskForReview = (orderId: string, reviewUrl: string) => Promise<ReviewAnswer>;

export interface NotifyClientOptions {
  notifyUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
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
