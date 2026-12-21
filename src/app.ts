import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerLoyaltyRoutes, type LoyaltyRouteDeps } from './http/loyalty.js';
import { registerPromotionRoutes, type PromotionRouteDeps } from './http/promotions.js';

export interface AppDeps extends LoyaltyRouteDeps, Omit<PromotionRouteDeps, 'auth' | 'csrf' | 'venueId'> {
  auth: LoyaltyRouteDeps['auth'] & PromotionRouteDeps['auth'];
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-growth: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) the loyalty stamp card routes and the promo code routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerLoyaltyRoutes(app, deps);
      registerPromotionRoutes(app, deps);
    },
  });
}
