import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { PromotionsService } from '../application/promotions.service.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

export interface PromotionRouteDeps {
  promotions: PromotionsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireService'>;
  csrf: CsrfOptions;
  /** Limits the public code check per client address, so codes cannot be guessed. */
  checkLimit: RequestHandler;
  venueId: string;
}

const promotionInput = z
  .strictObject({
    code: z.string().regex(/^[A-Za-z0-9_-]{3,40}$/),
    kind: z.enum(['percent', 'fixed']),
    value: z.number().int().min(1),
    min_basket_cents: z.number().int().min(0).default(0),
    starts_at: z.iso.datetime().nullable().default(null),
    ends_at: z.iso.datetime().nullable().default(null),
    max_redemptions: z.number().int().min(1).nullable().default(null),
    per_customer_limit: z.number().int().min(1).nullable().default(null),
  })
  .refine((input) => input.kind === 'fixed' || input.value <= 100)
  .refine((input) => input.starts_at === null || input.ends_at === null || input.ends_at > input.starts_at);

const checkInput = z.strictObject({ code: z.string().min(1).max(40), subtotal_cents: z.number().int().min(0) });
const evaluateInput = checkInput.extend({ customer_id: z.uuid().nullable().default(null) });

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

const MESSAGES = {
  promo_invalid: 'That code does not exist',
  promo_expired: 'That code has expired',
  promo_used_up: 'That code has no uses left',
  promo_min_basket: 'The basket is under the minimum of that code',
} as const;

/** Answers a priced code or its refusal (409). */
function answer(res: Response, result: Awaited<ReturnType<PromotionsService['evaluate']>>): void {
  if (typeof result === 'string') refuse(res, 409, result, MESSAGES[result]);
  else res.json(result);
}

/** Registers listing and creating promo codes (growth.manage), the public code check and the internal evaluate for ordering. Answers are never cached. */
export function registerPromotionRoutes(app: Express, deps: PromotionRouteDeps): void {
  const csrf = requireCsrf(deps.csrf);

  app.get('/api/v1/promotions', noStore, deps.auth.requireStaff('growth.manage'), async (_req, res) => {
    const staff = res.locals.staff as StaffIdentity;
    res.json({ items: await deps.promotions.list(staff.venueId) });
  });

  app.post('/api/v1/promotions', noStore, deps.auth.requireStaff('growth.manage'), csrf, async (req, res) => {
    const input = promotionInput.safeParse(req.body);
    if (!input.success) {
      refuse(res, 400, 'validation_error', 'Send code, kind, value (percent up to 100) and valid dates.');
      return;
    }
    const staff = res.locals.staff as StaffIdentity;
    const created = await deps.promotions.create(staff.venueId, input.data);
    if (created === 'code_taken') refuse(res, 409, 'code_taken', 'That code already exists');
    else res.status(201).json(created);
  });

  app.post('/api/v1/orders/quote/promo', noStore, deps.checkLimit, async (req, res) => {
    const input = checkInput.safeParse(req.body);
    if (!input.success) {
      refuse(res, 400, 'validation_error', 'Send code and subtotal_cents.');
      return;
    }
    answer(res, await deps.promotions.evaluate(deps.venueId, { ...input.data, customer_id: null }));
  });

  app.post(
    '/internal/promotions/evaluate',
    noStore,
    deps.auth.requireService('promotions.evaluate'),
    async (req, res) => {
      const input = evaluateInput.safeParse(req.body);
      if (!input.success) {
        refuse(res, 400, 'validation_error', 'Send code, subtotal_cents and customer_id.');
        return;
      }
      answer(res, await deps.promotions.evaluate(deps.venueId, input.data));
    },
  );
}
