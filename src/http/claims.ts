import type { Request } from 'express';
import { readCookie } from './csrf.js';

/** The claims of the staff access token in the cookie. Call it only after requireStaff() verified the token. */
export function claimsOf(
  req: Request,
  staffCookie: string,
): { stf?: unknown; name?: unknown; amr?: unknown; iat?: unknown } {
  const payload = String(readCookie(req, staffCookie).split('.')[1]);
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
}
