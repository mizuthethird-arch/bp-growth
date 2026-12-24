import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerCustomerDataRoutes } from './http/customer-data.js';
import { registerFeedbackRoutes, type FeedbackRouteDeps } from './http/feedback.js';
import { registerGiftCardRoutes, type GiftCardRouteDeps } from './http/gift-cards.js';
import { registerLoyaltyRoutes, type LoyaltyRouteDeps } from './http/loyalty.js';
import { registerReviewRequestRoutes, type ReviewRequestRouteDeps } from './http/review-requests.js';
import { registerPromotionRoutes, type PromotionRouteDeps } from './http/promotions.js';

export interface AppDeps
  extends
    LoyaltyRouteDeps,
    Omit<GiftCardRouteDeps, 'auth' | 'csrf'>,
    Omit<ReviewRequestRouteDeps, 'auth' | 'csrf'>,
    Omit<PromotionRouteDeps, 'auth' | 'csrf' | 'venueId'>,
    Omit<FeedbackRouteDeps, 'auth'> {
  auth: LoyaltyRouteDeps['auth'] & PromotionRouteDeps['auth'];
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-growth: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) the loyalty stamp card routes, the promo code routes, the rating routes, the review requests, the gift cards and the data of a customer for the export. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerLoyaltyRoutes(app, deps);
      registerPromotionRoutes(app, deps);
      registerFeedbackRoutes(app, deps);
      registerReviewRequestRoutes(app, deps);
      registerGiftCardRoutes(app, deps);
      registerCustomerDataRoutes(app, deps);
    },
  });
}
