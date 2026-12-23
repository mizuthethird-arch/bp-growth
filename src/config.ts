import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-growth on top of the common ones. */
export function loadGrowthConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      PROMO_CHECKS_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(20),
      FEEDBACK_PER_IP_PER_MINUTE: z.coerce.number().int().min(1).default(10),
      FEEDBACK_PER_TOKEN_PER_MINUTE: z.coerce.number().int().min(1).default(5),
      VENUE_ID: z.string().min(1).default('11111111-1111-1111-1111-111111111111'),
      IDENTITY_URL: z.url(),
      OPS_URL: z.url(),
      NOTIFY_URL: z.url(),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      GOOGLE_REVIEW_URL: z.url().default('https://search.google.com/local/writereview?placeid=dev'),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CUSTOMER_COOKIE: z.string().min(1).default('__Host-bp_c_at'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}
