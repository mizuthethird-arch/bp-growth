import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type { FeedbackService } from '../application/feedback.service.js';
import { cleanComment } from '../domain/comment.js';
import { refuse } from './body.js';

export interface FeedbackRouteDeps {
  feedback: FeedbackService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  /** Limits the ratings sent per tracking token and per client address. */
  feedbackLimit: RequestHandler;
}

const orderId = z.uuid();
const trackingToken = z.string().regex(/^[0-9a-f]{32}$/);
const feedbackInput = z.strictObject({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(500).nullish(),
});
const pageInput = z.object({
  cursor: z.uuid().nullable().default(null),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const REFUSALS = {
  not_found: { status: 404, message: 'No such order' },
  not_collected: { status: 409, message: 'The order was not picked up yet' },
  already_rated: { status: 409, message: 'This order already has a rating' },
} as const;

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

/** Registers the public rating of an order, proved with its tracking token, and the list of ratings for staff with reports.view. */
export function registerFeedbackRoutes(app: Express, deps: FeedbackRouteDeps): void {
  app.post('/api/v1/orders/:id/feedback', noStore, deps.feedbackLimit, async (req, res) => {
    const input = feedbackInput.safeParse(req.body);
    if (!input.success) {
      refuse(res, 400, 'validation_error', 'Send rating (1 to 5) and an optional comment of up to 500 characters.');
      return;
    }
    const id = orderId.safeParse(req.params['id']);
    const token = trackingToken.safeParse(req.get('x-tracking-token'));
    const result =
      id.success && token.success
        ? await deps.feedback.rate(id.data, token.data, {
            rating: input.data.rating,
            comment: cleanComment(input.data.comment),
          })
        : 'not_found';
    if (typeof result === 'string') refuse(res, REFUSALS[result].status, result, REFUSALS[result].message);
    else res.status(201).json(result);
  });

  app.get('/api/v1/feedback', noStore, deps.auth.requireStaff('reports.view'), async (req, res) => {
    const page = pageInput.safeParse(req.query);
    if (!page.success) {
      refuse(res, 400, 'validation_error', 'Send a cursor from the page before and a limit of 1 to 100.');
      return;
    }
    res.json(await deps.feedback.list((res.locals.staff as StaffIdentity).venueId, page.data));
  });
}
