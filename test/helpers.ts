import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express, RequestHandler } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { createFeedbackService } from '../src/application/feedback.service.js';
import { createGiftCardsService, type GiftCardsService } from '../src/application/gift-cards.service.js';
import {
  createGiftRedemptionsService,
  type GiftRedemptionsService,
} from '../src/application/gift-redemptions.service.js';
import { createLoyaltyService } from '../src/application/loyalty.service.js';
import type { ReviewRequestsService } from '../src/application/review-requests.service.js';
import type { SendGiftCard } from '../src/infrastructure/notify-client.js';
import type { CallPayments } from '../src/infrastructure/payments-client.js';
import { createPromotionsService } from '../src/application/promotions.service.js';

export const VENUE_ID = BAR_PRAZA_VENUE_ID;
export const ORIGIN = 'https://bp.localhost';
export const CSRF = 'csrf-token';
export const STAFF_ID = '22222222-2222-4222-8222-222222222222';
const ISSUER = 'https://identity.test';

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff and customer tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const sign = (audience: string, sub: string, claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience(audience)
      .setSubject(sub)
      .setIssuedAt(typeof claims['iat'] === 'number' ? claims['iat'] : undefined)
      .setExpirationTime('10m')
      .sign(privateKey);
  return {
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      customerCookie: '__Host-bp_c_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
    signStaff: (permissions: string[], extra: Record<string, unknown> = {}) =>
      sign('staff', STAFF_ID, { venue_id: VENUE_ID, role: 'staff', permissions, ...extra }),
    signCustomer: (sub: string) => sign('customer', sub, {}),
    signService: (scope: string) => sign('service', 'ordering', { scope }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

/** Asks nobody. For the tests of the other features. */
export const noReviews: ReviewRequestsService = {
  onRated: () => Promise.resolve(),
  sendNow: () => Promise.resolve('feature_disabled'),
  sendDue: () => Promise.resolve(),
};

export interface GiftDeps {
  payments?: CallPayments;
  sendMail?: SendGiftCard;
  now?: () => Date;
}
/** The gift card services, with a bp-payments and a bp-notify that do not answer unless the test gives them. */
export function giftServices(
  pool: DbPool,
  {
    payments = () => Promise.resolve(null),
    sendMail = () => Promise.resolve(false),
    now = () => new Date(),
  }: GiftDeps = {},
): { giftCards: GiftCardsService; redemptions: GiftRedemptionsService } {
  const common = { pool, venueId: VENUE_ID, payments, now };
  return {
    giftCards: createGiftCardsService({ ...common, codeSecret: 'gift-code-secret', sendMail }),
    redemptions: createGiftRedemptionsService(common),
  };
}

const noLimit: RequestHandler = (_req, _res, next) => next();

/** The app under test, wired like main.ts. */
export function testApp(
  identity: Identity,
  pool: DbPool,
  checkLimit: RequestHandler = noLimit,
  feedbackLimit: RequestHandler = noLimit,
  reviewRequests: ReviewRequestsService = noReviews,
  gifts: GiftDeps & { limits?: { buy: RequestHandler; code: RequestHandler } } = {},
): Express {
  return buildApp({
    serviceName: 'bp-growth',
    pool,
    logger: createLogger('silent'),
    broker,
    loyalty: createLoyaltyService({ pool }),
    promotions: createPromotionsService({ pool }),
    checkLimit,
    feedback: createFeedbackService({ pool, reviewRequests }),
    feedbackLimit,
    reviewRequests,
    ...giftServices(pool, gifts),
    giftCardLimits: gifts.limits ?? { buy: noLimit, code: noLimit },
    auth: identity.auth,
    csrf: { allowedOrigins: [ORIGIN], cookieName: '__Host-bp_csrf' },
    staffCookie: '__Host-bp_s_at',
    venueId: VENUE_ID,
  });
}
