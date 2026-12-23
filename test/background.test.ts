import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFlags } from '../src/infrastructure/flags.js';
import { startWorker } from '../src/infrastructure/worker.js';

describe('startWorker', () => {
  it('runs again after a failure and stops', async () => {
    const task = vi.fn().mockRejectedValueOnce(new Error('first')).mockResolvedValue(undefined);
    const onError = vi.fn();
    const worker = startWorker([task], 5, onError);
    await vi.waitFor(() => expect(task.mock.calls.length).toBeGreaterThan(1));
    await worker.stop();
    const runs = task.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(task).toHaveBeenCalledTimes(runs);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('waits for the running task when it stops', async () => {
    let finish = (): void => undefined;
    const done = vi.fn();
    const task = () => new Promise<void>((resolve) => (finish = resolve)).then(done);
    const stopping = startWorker([task], 5, vi.fn()).stop();
    finish();
    await stopping;
    expect(done).toHaveBeenCalledOnce();
  });
});

describe('createFlags', () => {
  let server: Server;
  let url: string;
  let answer: { status: number; body: string };
  let calls: number;
  beforeEach(async () => {
    calls = 0;
    server = createServer((_req, res) => {
      calls += 1;
      res.writeHead(answer.status).end(answer.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('reads once in 30 seconds and keeps the last answer while ops fails', async () => {
    let time = 0;
    answer = { status: 503, body: '' };
    const isEnabled = createFlags({ opsUrl: url, getServiceToken: () => Promise.resolve('t'), now: () => time });
    expect(await isEnabled('a')).toBe(false);
    answer = { status: 200, body: '{"items":[{"key":"a","enabled":true},{"key":"b","enabled":false}]}' };
    expect(await isEnabled('a')).toBe(false);
    time = 30_000;
    expect([await isEnabled('a'), await isEnabled('b'), calls]).toEqual([true, false, 2]);
    answer.body = 'not json';
    time = 60_000;
    expect(await isEnabled('a')).toBe(true);
  });
});
