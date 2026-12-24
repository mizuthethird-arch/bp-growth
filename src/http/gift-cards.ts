import { AppError, type createAuth, type StaffIdentity } from '@barpraza/service-kit';
import type { Express, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { GiftCardsService } from '../application/gift-cards.service.js';
import type { GiftRedemptionsService } from '../application/gift-redemptions.service.js';
import { refuse } from './body.js';
import { claimsOf } from './claims.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

export interface GiftCardRouteDeps {
  giftCards: GiftCardsService;
  redemptions: GiftRedemptionsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  csrf: CsrfOptions;
  staffCookie: string;
  /** Limits per client address: buying, and trying codes. */
  giftCardLimits: { buy: RequestHandler; code: RequestHandler };
}

const orderInput = z.strictObject({
  amount_cents: z.number().int().min(500).max(30_000),
  recipient_email: z.email().max(254),
  message: z.string().max(200).optional(),
  locale: z.enum(['es', 'gl']).default('es'),
});
const issueInput = orderInput
  .partial({ recipient_email: true })
  .extend({ paid_with: z.enum(['cash', 'card_terminal']) });
const codeInput = z.strictObject({ code: z.string().min(16).max(40) });
const redeemInput = codeInput.extend({ order_id: z.uuid() });

const REFUSALS = {
  not_found: [404, 'Not found'],
  gift_card_invalid: [404, 'That gift card does not exist or has expired'],
  gift_card_spent: [409, 'Nothing is left on that gift card'],
  nothing_to_pay: [409, 'The order is already paid'],
  order_cancelled: [409, 'The order was cancelled'],
  split_open: [409, 'The bill of the order is split'],
  no_open_shift: [409, 'Open a shift before selling gift cards'],
  online_payments_off: [503, 'Online payments are off'],
  payments_unavailable: [503, 'Payments do not answer now, try again'],
} as const;

/** Answers the result, or its refusal when it is one. */
function answer(res: Response, status: number, result: object | keyof typeof REFUSALS | null): void {
  if (result !== null && typeof result === 'object') {
    res.status(status).json(result);
    return;
  }
  const code = result ?? 'not_found';
  refuse(res, REFUSALS[code][0], code, REFUSALS[code][1]);
}

function read<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const input = schema.safeParse(body);
  if (input.success) return input.data;
  refuse(res, 422, 'validation_error', 'The body does not match the contract');
  return null;
}

function requestKeyOf(req: Request): string {
  const key = req.get('idempotency-key') ?? '';
  if (key === '' || key.length > 100) {
    throw new AppError('bad_request', 'Idempotency-Key header is required (1 to 100 characters)');
  }
  return key;
}

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

/** Registers buying, checking and redeeming a gift card for everybody, and selling and listing them for staff with growth.manage. */
export function registerGiftCardRoutes(app: Express, deps: GiftCardRouteDeps): void {
  const { giftCards, redemptions, giftCardLimits: limits } = deps;
  const staff = [noStore, deps.auth.requireStaff('growth.manage')];
  const staffOf = (res: Response) => res.locals.staff as StaffIdentity;

  app.post('/api/v1/gift-cards', noStore, limits.buy, async (req, res) => {
    const key = requestKeyOf(req);
    const input = read(orderInput, req.body, res);
    if (input !== null) answer(res, 201, await giftCards.buy(key, input));
  });

  app.get('/api/v1/gift-cards', ...staff, async (_req, res) => {
    res.json(await giftCards.board(staffOf(res).venueId));
  });

  app.post('/api/v1/gift-cards/issue', ...staff, requireCsrf(deps.csrf), async (req, res) => {
    const key = requestKeyOf(req);
    const input = read(issueInput, req.body, res);
    if (input === null) return;
    const { paid_with: method, ...card } = input;
    const claims = claimsOf(req, deps.staffCookie);
    const seller = {
      staff_id: String(claims.stf ?? staffOf(res).userId),
      staff_name: String(claims.name ?? staffOf(res).role),
      method,
    };
    answer(res, 201, await giftCards.issue(key, card, seller));
  });

  app.post('/api/v1/gift-cards/balance', noStore, limits.code, async (req, res) => {
    const input = read(codeInput, req.body, res);
    if (input !== null) answer(res, 200, (await giftCards.balance(input.code)) ?? 'gift_card_invalid');
  });

  app.post('/api/v1/gift-cards/redeem', noStore, limits.code, async (req, res) => {
    const input = read(redeemInput, req.body, res);
    if (input !== null) answer(res, 200, await redemptions.redeem(input.code, input.order_id));
  });

  app.get('/api/v1/gift-cards/:id/movements', ...staff, async (req, res) => {
    answer(res, 200, await giftCards.movements(staffOf(res).venueId, String(req.params['id'])));
  });

  app.get('/api/v1/gift-cards/:id', noStore, async (req, res) => {
    answer(res, 200, await giftCards.state(String(req.params['id'])));
  });
}
