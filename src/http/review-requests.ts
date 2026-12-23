import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import type { ReviewRequestsService } from '../application/review-requests.service.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

export interface ReviewRequestRouteDeps {
  reviewRequests: Pick<ReviewRequestsService, 'sendNow'>;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  csrf: CsrfOptions;
}

const input = z.strictObject({ feedback_id: z.uuid() });

const REFUSALS = {
  not_found: { status: 404, message: 'No such rating' },
  feature_disabled: { status: 409, message: 'Review requests are turned off' },
  rating_too_low: { status: 409, message: 'Only a rating of 4 or 5 can ask for a review' },
  no_consent: { status: 409, message: 'The customer did not accept marketing messages' },
  already_requested: { status: 409, message: 'The customer was asked in the last 90 days' },
} as const;

/** Registers the button that asks for a Google review by hand (growth.manage). */
export function registerReviewRequestRoutes(app: Express, deps: ReviewRequestRouteDeps): void {
  app.post(
    '/api/v1/review-requests/send',
    deps.auth.requireStaff('growth.manage'),
    requireCsrf(deps.csrf),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const body = input.safeParse(req.body);
      if (!body.success) return refuse(res, 400, 'validation_error', 'Send the feedback_id of a rating.');
      const { venueId } = res.locals.staff as StaffIdentity;
      const result = await deps.reviewRequests.sendNow(venueId, body.data.feedback_id);
      if (typeof result === 'string') refuse(res, REFUSALS[result].status, result, REFUSALS[result].message);
      else res.json(result);
    },
  );
}
