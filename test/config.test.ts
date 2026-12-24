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
  IDENTITY_URL: 'http://identity:3000',
  OPS_URL: 'http://ops:3000',
  NOTIFY_URL: 'http://notify:3000',
  SERVICE_CLIENT_SECRET: 'secret',
  GIFT_CARD_CODE_SECRET: 'a-secret-of-thirty-two-characters',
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

  it('limits the ratings per address and per token, with defaults', () => {
    const config = loadGrowthConfig(base);
    expect(config.FEEDBACK_PER_IP_PER_MINUTE).toBe(10);
    expect(config.FEEDBACK_PER_TOKEN_PER_MINUTE).toBe(5);
    const changed = loadGrowthConfig({ ...base, FEEDBACK_PER_IP_PER_MINUTE: '30', FEEDBACK_PER_TOKEN_PER_MINUTE: '3' });
    expect(changed.FEEDBACK_PER_IP_PER_MINUTE).toBe(30);
    expect(changed.FEEDBACK_PER_TOKEN_PER_MINUTE).toBe(3);
  });

  it.each(['FEEDBACK_PER_IP_PER_MINUTE', 'FEEDBACK_PER_TOKEN_PER_MINUTE'])('refuses a %s of 0', (name) => {
    expect(() => loadGrowthConfig({ ...base, [name]: '0' })).toThrow();
  });

  it('needs a long secret for the gift card codes', () => {
    expect(loadGrowthConfig(base).PAYMENTS_URL).toBe('http://payments:3000');
    expect(() => loadGrowthConfig({ ...base, GIFT_CARD_CODE_SECRET: 'short' })).toThrow();
    expect(() => loadGrowthConfig({ ...base, GIFT_CARD_CODE_SECRET: undefined })).toThrow();
  });

  it('refuses a missing JWKS URL', () => {
    expect(() => loadGrowthConfig({ ...base, JWKS_URL: undefined })).toThrow();
  });

  it('keeps the retention job off unless it is on', () => {
    expect(loadGrowthConfig(base).RETENTION).toBe('off');
    expect(loadGrowthConfig({ ...base, RETENTION: 'on' }).RETENTION).toBe('on');
    expect(loadGrowthConfig({ ...base, RETENTION: 'off' }).RETENTION).toBe('off');
  });

  it.each(['true', 'ON', ''])('refuses a RETENTION of "%s"', (value) => {
    expect(() => loadGrowthConfig({ ...base, RETENTION: value })).toThrow();
  });

  it('keeps the gift card messages 30 days by default', () => {
    expect(loadGrowthConfig(base).GIFT_MESSAGE_RETENTION_DAYS).toBe(30);
    expect(loadGrowthConfig({ ...base, GIFT_MESSAGE_RETENTION_DAYS: '1' }).GIFT_MESSAGE_RETENTION_DAYS).toBe(1);
  });

  it.each(['0', '-1', '1.5', 'thirty'])('refuses a GIFT_MESSAGE_RETENTION_DAYS of %s', (value) => {
    expect(() => loadGrowthConfig({ ...base, GIFT_MESSAGE_RETENTION_DAYS: value })).toThrow();
  });
});
