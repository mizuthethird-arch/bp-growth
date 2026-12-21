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
import { createLoyaltyService } from './application/loyalty.service.js';
import { createPromotionsService } from './application/promotions.service.js';
import { loadGrowthConfig } from './config.js';
import { consumeOrders } from './consumers/loyalty.consumer.js';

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
});
const loyalty = createLoyaltyService({ pool });
const promotions = createPromotionsService({ pool });
const checkLimit = rateLimit(createValkeyStore(valkey), [
  { name: 'promo-check-ip', limit: config.PROMO_CHECKS_PER_IP_PER_MINUTE, windowMs: 60_000, key: byIp },
]);
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();
const orders = await consumeOrders({
  broker,
  pool,
  loyalty,
  promotions,
  onError: (error) => logger.error({ err: error }, 'loyalty event failed'),
});

const server = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  loyalty,
  promotions,
  checkLimit,
  auth,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  staffCookie: config.STAFF_COOKIE,
  venueId: config.VENUE_ID,
}).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [relay, orders, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
