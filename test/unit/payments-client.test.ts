import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createPaymentsClient, errorCodeOf } from '../../src/infrastructure/payments-client.js';

let server: Server;
let url: string;
let answer: { status: number; body?: string };
let seen: string;

beforeEach(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seen = `${String(req.method)} ${String(req.url)} ${String(req.headers.authorization)} ${body}`;
      res.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const call = (paymentsUrl: string) =>
  createPaymentsClient({ paymentsUrl, venueId: 'v1', getServiceToken: (scope) => Promise.resolve(scope) })(
    'gift-cards/c1/sale',
    { amount_cents: 500 },
  );

it('sends the venue and a service token, and reads the answer', async () => {
  answer = { status: 204 };
  expect(await call(url)).toEqual({ status: 204, body: {} });
  expect(seen).toBe('POST /internal/gift-cards/c1/sale Bearer payments.gift {"venue_id":"v1","amount_cents":500}');
  answer = { status: 409, body: '{"error":{"code":"no_open_shift"}}' };
  expect(errorCodeOf(await call(url))).toBe('no_open_shift');
});

it('answers null when nobody knows what happened', async () => {
  answer = { status: 502, body: 'bad gateway' };
  expect(await call(url)).toBeNull();
  expect(await call('http://127.0.0.1:1')).toBeNull();
  expect(errorCodeOf(null)).toBe('');
});
