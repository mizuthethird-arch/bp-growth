import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerLoyaltyRoutes, type LoyaltyRouteDeps } from './http/loyalty.js';

export interface AppDeps extends LoyaltyRouteDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-growth: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) and the loyalty stamp card routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => registerLoyaltyRoutes(app, deps),
  });
}
