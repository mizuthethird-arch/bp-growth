const TIMEOUT_MS = 10_000;

export interface PaymentsAnswer {
  status: number;
  body: Record<string, unknown>;
}

/** Null when bp-payments did not answer, so nobody knows if the call was done. */
export type CallPayments = (path: string, body: object) => Promise<PaymentsAnswer | null>;

export interface PaymentsClientOptions {
  paymentsUrl: string;
  venueId: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Calls the gift card routes of bp-payments. */
export function createPaymentsClient({ paymentsUrl, venueId, getServiceToken }: PaymentsClientOptions): CallPayments {
  return async (path, body) => {
    try {
      const response = await fetch(`${paymentsUrl}/internal/${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await getServiceToken('payments.gift')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ venue_id: venueId, ...body }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const answer = response.status === 204 ? {} : ((await response.json()) as Record<string, unknown>);
      return { status: response.status, body: answer };
    } catch {
      return null;
    }
  };
}

/** The error code of an answer, or an empty text. */
export const errorCodeOf = (answer: PaymentsAnswer | null): string =>
  (answer?.body['error'] as { code?: string } | undefined)?.code ?? '';
