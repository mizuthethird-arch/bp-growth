import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { LoyaltyService } from '../application/loyalty.service.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { requireRecentSignIn } from './recent-sign-in.js';

export interface LoyaltyRouteDeps {
  loyalty: LoyaltyService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireCustomer'>;
  csrf: CsrfOptions;
  staffCookie: string;
  venueId: string;
}

const programInput = z.strictObject({
  stamps_required: z.number().int().min(2).max(50),
  reward_label: z.string().trim().min(1).max(80),
  active: z.boolean(),
});
const cardId = z.uuid();

const customerOf = (res: Response): string => (res.locals.customer as { userId: string }).userId;
const staffOf = (res: Response): StaffIdentity => res.locals.staff as StaffIdentity;

/** Registers the stamp card of a customer, the program settings (growth.manage) and the redeem at the bar (payments.comp, recent PIN). Answers are never cached. */
export function registerLoyaltyRoutes(app: Express, deps: LoyaltyRouteDeps): void {
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  const csrf = requireCsrf(deps.csrf);

  app.get('/api/v1/me/loyalty', noStore, deps.auth.requireCustomer(), async (_req, res) => {
    res.json(await deps.loyalty.cardOf(deps.venueId, customerOf(res)));
  });

  app.put('/api/v1/loyalty/program', noStore, deps.auth.requireStaff('growth.manage'), csrf, async (req, res) => {
    const input = programInput.safeParse(req.body);
    if (!input.success) {
      refuse(res, 400, 'validation_error', 'Send stamps_required (2 to 50), reward_label and active.');
      return;
    }
    res.json(await deps.loyalty.setProgram(staffOf(res).venueId, input.data));
  });

  app.post(
    '/api/v1/loyalty/cards/:id/redeem',
    noStore,
    deps.auth.requireStaff('payments.comp'),
    requireRecentSignIn(deps.staffCookie),
    csrf,
    async (req, res) => {
      const id = String(req.params['id']);
      const staff = staffOf(res);
      const result = cardId.safeParse(id).success
        ? await deps.loyalty.redeem(staff.venueId, id, staff.userId)
        : 'not_found';
      if (result === 'not_found') refuse(res, 404, 'not_found', 'No such card');
      else if (result === 'already_redeemed') refuse(res, 409, 'already_redeemed', 'This card has no reward left');
      else res.json(result);
    },
  );
}
