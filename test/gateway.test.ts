// The gateway contract (SDLC §4.4, §6) against a local fake gateway. Never the real one.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WatchEvent } from '../src/events';
import type { InhibitDecision } from '../src/inhibit';
import { InhibitWriter, type WriterOptions } from '../src/sinks/gateway';

const TOKEN = 'test-token-not-real-123';

interface Received {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  status: number;
}

/** A fake gateway: `answer` decides each status (and an optional delay); every request is recorded. */
class FakeGateway {
  /** In the order the gateway applied them (after any delay), as the PLC would see them. */
  received: Received[] = [];
  answer: (n: number, body: string) => { status: number; delayMs?: number } = () => ({ status: 200 });
  private count = 0;
  private server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { status, delayMs } = this.answer(++this.count, body);
      setTimeout(() => {
        this.received.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body, status });
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: status < 300 }));
      }, delayMs ?? 0);
    });
  });
  url = '';
  async start(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/data/v1/connections/conn/outputs/Write_inhibit/value`;
  }
  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }
  /** Bodies the gateway accepted (2xx), in order: what the PLC ended up with. */
  get accepted(): string[] {
    return this.received.filter((r) => r.status < 300).map((r) => r.body);
  }
}

let gw: FakeGateway;
let events: WatchEvent[];
beforeEach(async () => {
  gw = new FakeGateway();
  await gw.start();
  events = [];
});
afterEach(() => gw.close());

function writer(over: Partial<WriterOptions> = {}): InhibitWriter {
  return new InhibitWriter({
    mode: 'write',
    url: gw.url,
    token: TOKEN,
    timeoutMs: 500,
    watcher: 'test',
    emit: async (evs) => void events.push(...evs),
    backoffMs: [20, 40, 60],
    stopBudgetMs: 1500,
    ...over,
  });
}
const inhibit = (version = 1): InhibitDecision => ({ value: true, reason: 'RECOMMENDATION', key: 'recommendation@901', version, text: 'Inhibit operator' });
const release = (version = 2): InhibitDecision => ({ value: false, reason: 'RECOMMENDATION', key: 'recommendation@901', version, text: 'Release batch' });
const writes = () => events.filter((e) => e.type === 'inhibit_write');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function freePort(): Promise<number> {
  const srv = http.createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address() as AddressInfo;
  await new Promise((r) => srv.close(r));
  return port;
}

describe('InhibitWriter, write mode (SRW-FR-19)', () => {
  it('POSTs a bare true with the content type and the bearer token, and logs it', async () => {
    const w = writer();
    w.want(inhibit());
    await w.settled();
    expect(gw.received).toHaveLength(1);
    expect(gw.received[0]).toMatchObject({ method: 'POST', path: '/data/v1/connections/conn/outputs/Write_inhibit/value', body: 'true' });
    expect(gw.received[0]!.headers['content-type']).toBe('application/json');
    expect(gw.received[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(w.accepted).toBe(true);
    expect(writes()).toEqual([
      expect.objectContaining({ type: 'inhibit_write', value: true, reason: 'RECOMMENDATION', key: 'recommendation@901', version: 1, text: 'Inhibit operator', result: 'ok', status: 200, attempt: 1 }),
    ]);
  });

  it('the first decision is sent, then only flips: a new text with the same value sends nothing', async () => {
    const w = writer();
    w.want(inhibit(1));
    await w.settled();
    w.want(inhibit(2)); // another "Inhibit…" text
    w.want(inhibit(3));
    await w.settled();
    w.want(release(4));
    await w.settled();
    w.want(release(5));
    await w.settled();
    expect(gw.received.map((r) => r.body)).toEqual(['true', 'false']);
  });

  it('the first decision after a start is sent even when it is false', async () => {
    const w = writer();
    w.want(release());
    await w.settled();
    expect(gw.received.map((r) => r.body)).toEqual(['false']);
  });

  it('nothing decided (null): nothing sent', async () => {
    const w = writer();
    w.want(null);
    await w.settled();
    expect(gw.received).toHaveLength(0);
    expect(w.accepted).toBeNull();
  });

  it('a failing gateway: logged once as failed, retried until it accepts, then ok with the try number', async () => {
    gw.answer = (n) => ({ status: n <= 2 ? 503 : 200 });
    const w = writer();
    w.want(inhibit());
    await w.settled();
    expect(gw.received.map((r) => [r.body, r.status])).toEqual([['true', 503], ['true', 503], ['true', 200]]);
    expect(writes().map((e) => [e.result, e.status, e.attempt])).toEqual([['failed', 503, 1], ['ok', 200, 3]]);
    expect(writes()[0]!.detail).toBe('the gateway answered 503');
  });

  it('latest value wins: true wanted while the gateway is down, then false: true is never accepted', async () => {
    let down = true;
    gw.answer = () => ({ status: down ? 503 : 200 });
    const w = writer();
    w.want(inhibit());
    await sleep(30);
    w.want(release());
    down = false;
    await w.settled();
    expect(gw.accepted).toEqual(['false']);
    expect(w.accepted).toBe(false);
  });

  it('a flip back to the accepted value while retrying ends the retries without sending', async () => {
    const w = writer();
    w.want(release());
    await w.settled(); // the gateway has false
    gw.answer = () => ({ status: 503 });
    w.want(inhibit());
    await sleep(10);
    w.want(release()); // false again: the gateway already has it
    await w.settled();
    expect(gw.accepted).toEqual(['false']);
    expect(gw.received.filter((r) => r.body === 'true').length).toBeLessThanOrEqual(2);
  });

  it('want() never waits for a slow gateway', async () => {
    gw.answer = () => ({ status: 200, delayMs: 300 });
    const w = writer();
    const t0 = Date.now();
    w.want(inhibit());
    expect(Date.now() - t0).toBeLessThan(20);
    await w.settled();
    expect(w.accepted).toBe(true);
  });

  it('no answer in time and network errors are failures, and the detail names neither the address nor the token', async () => {
    gw.answer = () => ({ status: 200, delayMs: 2000 });
    const slow = writer({ timeoutMs: 100, backoffMs: [5000] });
    slow.want(inhibit());
    await sleep(250);
    expect(writes()[0]).toMatchObject({ result: 'failed', detail: 'no answer in time', attempt: 1 });
    await slow.stop('SIGINT');

    events = [];
    const port = await freePort(); // nothing listens there
    const closed = writer({ url: `http://127.0.0.1:${port}/x`, backoffMs: [5000] });
    closed.want(inhibit());
    await sleep(100);
    expect(writes()[0]).toMatchObject({ result: 'failed', detail: 'network error (ECONNREFUSED)' });
    await closed.stop('SIGINT');
    const all = JSON.stringify(events);
    expect(all).not.toContain('127.0.0.1');
    expect(all).not.toContain(TOKEN);
  });

  it('refuses write mode without a URL or a token', () => {
    expect(() => writer({ url: null })).toThrow(/WRITE_URL and WRITE_TOKEN/);
    expect(() => writer({ token: null })).toThrow(/WRITE_URL and WRITE_TOKEN/);
  });
});

describe('InhibitWriter.stop (SRW-FR-18, SRW-E19)', () => {
  it('writes false before the watcher goes, with the stop reason', async () => {
    const w = writer();
    w.want(inhibit());
    await w.settled();
    await w.stop('SIGINT');
    expect(gw.accepted).toEqual(['true', 'false']);
    expect(writes().at(-1)).toMatchObject({ value: false, reason: 'SIGINT', result: 'ok' });
    expect(writes().at(-1)).not.toHaveProperty('key');
  });

  it('writes false on a stop even when nothing was decided in this run', async () => {
    const w = writer();
    await w.stop('LOGIN_PAGE');
    expect(gw.accepted).toEqual(['false']);
  });

  it('sends nothing when the gateway already has false', async () => {
    const w = writer();
    w.want(release());
    await w.settled();
    await w.stop('SIGTERM');
    expect(gw.received.map((r) => r.body)).toEqual(['false']);
  });

  it('cuts a retry wait short, and the old true never lands after the false', async () => {
    let down = true;
    gw.answer = () => ({ status: down ? 503 : 200 });
    const w = writer({ backoffMs: [60_000] });
    w.want(inhibit());
    await sleep(50); // failed once, now in a 60 s wait
    down = false;
    const t0 = Date.now();
    await w.stop('SIGINT');
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(gw.accepted).toEqual(['false']);
  });

  it('lets a request in flight finish first, then writes false', async () => {
    gw.answer = (n) => ({ status: 200, delayMs: n === 1 ? 200 : 0 });
    const w = writer();
    w.want(inhibit());
    await sleep(20); // true is in flight
    await w.stop('SIGTERM');
    expect(gw.accepted).toEqual(['true', 'false']);
  });

  it('gives up within its budget when the gateway is down, and logs that', async () => {
    gw.answer = () => ({ status: 503 });
    const w = writer({ stopBudgetMs: 1200 });
    const t0 = Date.now();
    await w.stop('SIGINT');
    expect(Date.now() - t0).toBeLessThan(1700);
    expect(writes().at(-1)).toMatchObject({ value: false, result: 'failed', status: 503 });
    expect(String(writes().at(-1)!.detail)).toMatch(/Gave up: the watcher is stopping/);
  });

  it('after a stop, want() sends nothing more', async () => {
    const w = writer();
    await w.stop('SIGINT');
    w.want(inhibit());
    await w.settled();
    expect(gw.received.map((r) => r.body)).toEqual(['false']);
  });
});

describe('InhibitWriter, log mode (SRW-E18)', () => {
  it('logs the same decisions as a dry run and sends nothing, even with a URL set', async () => {
    const w = writer({ mode: 'log' });
    w.want(inhibit(1));
    w.want(inhibit(2));
    await w.settled();
    w.want(release(3));
    await w.settled();
    await w.stop('SIGINT'); // already false: nothing more
    expect(gw.received).toHaveLength(0);
    expect(writes().map((e) => [e.value, e.result])).toEqual([[true, 'dry_run'], [false, 'dry_run']]);
  });

  it('a stop while true logs a dry-run false; no URL or token is needed', async () => {
    const w = writer({ mode: 'log', url: null, token: null });
    w.want(inhibit());
    await w.settled();
    await w.stop('LOGIN_PAGE');
    expect(writes().map((e) => [e.value, e.reason, e.result])).toEqual([[true, 'RECOMMENDATION', 'dry_run'], [false, 'LOGIN_PAGE', 'dry_run']]);
  });
});
