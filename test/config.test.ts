import { describe, expect, it } from 'vitest';
import { loadGrowthConfig } from '../src/config.js';

const base = {
  SERVICE_NAME: 'bp-growth',
  DB_HOST: 'mysql',
  DB_NAME: 'growth',
  DB_USER: 'growth',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://growth:growth@rabbitmq:5672/bp',
  VALKEY_URL: 'redis://valkey:6379',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://public.bp.localhost',
};

describe('loadGrowthConfig', () => {
  it('reads the settings, splits the allowed origins and has the cookie and venue defaults', () => {
    const config = loadGrowthConfig(base);
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://public.bp.localhost']);
    expect(config.STAFF_COOKIE).toBe('__Host-bp_s_at');
    expect(config.CUSTOMER_COOKIE).toBe('__Host-bp_c_at');
    expect(config.VENUE_ID).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('refuses a missing JWKS URL', () => {
    const { JWKS_URL: _jwks, ...rest } = base;
    expect(() => loadGrowthConfig(rest)).toThrow();
  });
});
