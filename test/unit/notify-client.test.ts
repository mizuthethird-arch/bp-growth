import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createGiftCardMailer, createNotifyClient } from '../../src/infrastructure/notify-client.js';

let server: Server;
let url: string;
let status: number;
let seen: string;

beforeEach(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seen = `${String(req.method)} ${String(req.url)} ${String(req.headers.authorization)} ${body}`;
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const ask = (notifyUrl: string) =>
  createNotifyClient({ notifyUrl, getServiceToken: (scope) => Promise.resolve(scope) })('o1', 'https://g.test');

it('asks bp-notify and reads its answer', async () => {
  status = 200;
  expect(await ask(url)).toBe('sent');
  expect(seen).toBe(
    'POST /internal/review-messages Bearer messages.review {"order_id":"o1","review_url":"https://g.test"}',
  );
  status = 409;
  expect(await ask(url)).toBe('no_consent');
  status = 503;
  expect(await ask(url)).toBe('failed');
  expect(await ask('http://127.0.0.1:1')).toBe('failed');
});

it('mails a gift card and tells if bp-notify took it', async () => {
  const send = (notifyUrl: string) =>
    createGiftCardMailer({ notifyUrl, getServiceToken: (scope) => Promise.resolve(scope) })({
      to: 'ana@example.com',
      locale: 'gl',
      code: 'BPRZ-AAAA-BBBB-CCCC-DDDD',
      amount_cents: 5050,
      message: 'Felicidades',
      expires_at: new Date('2028-12-24T23:30:00Z'),
    });
  status = 200;
  expect(await send(url)).toBe(true);
  expect(seen).toMatch(/^POST \/internal\/notifications Bearer notifications.send /);
  expect(JSON.parse(seen.slice(seen.indexOf('{')))).toEqual({
    template: 'gift_card',
    channel: 'email',
    to: 'ana@example.com',
    locale: 'gl',
    variables: {
      code: 'BPRZ-AAAA-BBBB-CCCC-DDDD',
      message: 'Felicidades',
      amount: '50,50\u00a0€',
      expires_on: '25/12/28',
    },
  });
  status = 502;
  expect(await send(url)).toBe(false);
  expect(await send('http://127.0.0.1:1')).toBe(false);
});
