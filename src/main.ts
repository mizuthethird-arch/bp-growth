import {
  byIp,
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  createValkeyStore,
  listenForShutdown,
  rateLimit,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { createFeedbackService } from './application/feedback.service.js';
import { createGiftCardsService } from './application/gift-cards.service.js';
import { createGiftRedemptionsService } from './application/gift-redemptions.service.js';
import { createLoyaltyService } from './application/loyalty.service.js';
import { createPromotionsService } from './application/promotions.service.js';
import { forgetGiftMessages } from './application/retention.js';
import { createReviewRequestsService } from './application/review-requests.service.js';
import { loadGrowthConfig } from './config.js';
import { consumeOrders } from './consumers/loyalty.consumer.js';
import { startDailyJob } from './infrastructure/daily-job.js';
import { createFlags } from './infrastructure/flags.js';
import { createGiftCardMailer, createNotifyClient } from './infrastructure/notify-client.js';
import { createPaymentsClient } from './infrastructure/payments-client.js';
import { startWorker } from './infrastructure/worker.js';

const WORK_EVERY_MS = 15_000;

const config = loadGrowthConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  customerCookie: config.CUSTOMER_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'growth',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const loyalty = createLoyaltyService({ pool });
const promotions = createPromotionsService({ pool });
const { getServiceToken } = auth;
const reviewRequests = createReviewRequestsService({
  pool,
  isEnabled: createFlags({ opsUrl: config.OPS_URL, getServiceToken }),
  ask: createNotifyClient({ notifyUrl: config.NOTIFY_URL, getServiceToken }),
  reviewUrl: config.GOOGLE_REVIEW_URL,
});
const feedback = createFeedbackService({ pool, reviewRequests });
const venueId = config.VENUE_ID;
const payments = createPaymentsClient({ paymentsUrl: config.PAYMENTS_URL, venueId, getServiceToken });
const giftCards = createGiftCardsService({
  pool,
  venueId,
  codeSecret: config.GIFT_CARD_CODE_SECRET,
  payments,
  sendMail: createGiftCardMailer({ notifyUrl: config.NOTIFY_URL, getServiceToken }),
});
const redemptions = createGiftRedemptionsService({ pool, venueId, payments });
const limits = createValkeyStore(valkey);
const checkLimit = rateLimit(limits, [
  { name: 'promo-check-ip', limit: config.PROMO_CHECKS_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
]);
const feedbackLimit = rateLimit(limits, [
  { name: 'feedback-ip', limit: config.FEEDBACK_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
  {
    name: 'feedback-token',
    limit: config.FEEDBACK_PER_TOKEN_PER_MINUTE,
    windowMs: 60_000,
    key: (req) => req.get('x-tracking-token'),
  },
]);
const giftCardLimits = {
  buy: rateLimit(limits, [
    { name: 'gift-card-buy-ip', limit: config.GIFT_CARD_ORDERS_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
  ]),
  code: rateLimit(limits, [
    { name: 'gift-card-code-ip', limit: config.GIFT_CARD_CODES_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
  ]),
};
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();
const orders = await consumeOrders({
  broker,
  pool,
  loyalty,
  promotions,
  feedback,
  giftCards,
  redemptions,
  onError: (error) => logger.error({ err: error }, 'order event failed'),
});

const server = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  loyalty,
  promotions,
  checkLimit,
  feedback,
  feedbackLimit,
  reviewRequests,
  giftCards,
  redemptions,
  giftCardLimits,
  auth,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  staffCookie: config.STAFF_COOKIE,
  venueId,
}).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
const worker = startWorker(
  [reviewRequests.sendDue, giftCards.sendDueMails, redemptions.retryOpen, giftCards.forgetOld],
  WORK_EVERY_MS,
  (error) => logger.error({ err: error }, 'background work failed'),
);
const retention = startDailyJob({
  name: 'retention',
  isOn: config.RETENTION === 'on',
  logger,
  run: () => forgetGiftMessages(pool, config.GIFT_MESSAGE_RETENTION_DAYS),
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [
    retention,
    worker,
    relay,
    orders,
    { stop: () => broker.close() },
    { stop: async () => valkey.disconnect() },
  ],
});
