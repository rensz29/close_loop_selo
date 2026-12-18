import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Response } from 'playwright';
import { createRecorder, DiscoverStats, formatSummary, INDEX_FILE, pruneRaw, rawFileName, type IndexEntry } from '../src/discover';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srw-discover-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Just the parts of a Playwright Response the recorder uses. */
function fakeResponse(url: string, body: string | Error, { status = 200, method = 'GET', postData = null as string | null } = {}): Response {
  return {
    url: () => url,
    status: () => status,
    ok: () => status >= 200 && status < 300,
    request: () => ({ method: () => method, postData: () => postData }),
    body: async () => {
      if (body instanceof Error) throw body;
      return Buffer.from(body);
    },
  } as unknown as Response;
}

const GETDATA = 'https://cerebra.example/web/api/getData?url=';
const readIndex = (): IndexEntry[] =>
  fs.readFileSync(path.join(dir, INDEX_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as IndexEntry);

describe('rawFileName', () => {
  it('is sortable by time and safe on Windows', () => {
    expect(rawFileName(new Date('2026-12-18T06:02:11.204Z'), 42, '/assetMonitoring/getHmiParameters')).toBe(
      '2026-12-18T06-02-11-204Z_000042_assetMonitoring_getHmiParameters.json',
    );
    expect(rawFileName(new Date('2026-12-18T06:02:11.204Z'), 1, '/a b?c:d')).toBe('2026-12-18T06-02-11-204Z_000001_a_b_c_d.json');
  });
});

describe('createRecorder', () => {
  it('saves a body once per change and lists every answer in the index', async () => {
    const rec = createRecorder(dir);
    const url = `${GETDATA}/assetMonitoring/getHmiParameters%3FassetId%3D7`;
    rec.onResponse(fakeResponse(url, '{"oc":{"135165":{"value":0}}}'));
    await rec.flush();
    rec.onResponse(fakeResponse(url, '{"oc":{"135165":{"value":0}}}'));
    await rec.flush();
    rec.onResponse(fakeResponse(url, '{"oc":{"135165":{"value":1}}}'));
    await rec.flush();

    const index = readIndex();
    expect(index.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(index[0]).toMatchObject({ endpoint: '/assetMonitoring/getHmiParameters', innerUrl: '/assetMonitoring/getHmiParameters?assetId=7', status: 200, json: true });
    expect(index[1]).toMatchObject({ sameAsPrevious: true, file: index[0]!.file });
    expect(index[2]!.file).not.toBe(index[0]!.file);
    expect(rec.saved()).toBe(2);
    expect(fs.readFileSync(path.join(dir, index[2]!.file!), 'utf8')).toBe('{"oc":{"135165":{"value":1}}}');
    expect(rec.stats.rows()[0]).toMatchObject({ count: 3, distinctBodies: 2, changes: 1 });
  });

  it('keeps answers with different inner queries apart', async () => {
    const rec = createRecorder(dir);
    rec.onResponse(fakeResponse(`${GETDATA}/assetMonitoring/x%3Fa%3D1`, '{}'));
    rec.onResponse(fakeResponse(`${GETDATA}/assetMonitoring/x%3Fa%3D2`, '{}'));
    await rec.flush();
    expect(rec.saved()).toBe(2);
    expect(rec.stats.rows().map((r) => r.innerUrl).sort()).toEqual(['/assetMonitoring/x?a=1', '/assetMonitoring/x?a=2']);
  });

  it('ignores other traffic, and records errors and non-JSON without stopping', async () => {
    const rec = createRecorder(dir);
    rec.onResponse(fakeResponse('https://cerebra.example/socket.io/?EIO=3', 'x'));
    rec.onResponse(fakeResponse(`${GETDATA}/assetMonitoring/a`, '<html>error</html>', { status: 500 }));
    rec.onResponse(fakeResponse(`${GETDATA}/assetMonitoring/b`, '<html>not json</html>'));
    rec.onResponse(fakeResponse(`${GETDATA}/assetMonitoring/c`, new Error('Response body is unavailable for redirect responses\nmore')));
    rec.onResponse(fakeResponse(`${GETDATA}/assetMonitoring/d`, '{}', { method: 'POST', postData: 'x'.repeat(2500) }));
    await rec.flush();

    const byEndpoint = Object.fromEntries(readIndex().map((e) => [e.endpoint, e]));
    expect(Object.keys(byEndpoint).sort()).toEqual(['/assetMonitoring/a', '/assetMonitoring/b', '/assetMonitoring/c', '/assetMonitoring/d']);
    expect(byEndpoint['/assetMonitoring/a']).toMatchObject({ status: 500 });
    expect(byEndpoint['/assetMonitoring/a']!.file).toBeUndefined();
    expect(byEndpoint['/assetMonitoring/b']).toMatchObject({ json: false });
    expect(byEndpoint['/assetMonitoring/c']!.error).toBe('body not available: Response body is unavailable for redirect responses');
    expect(byEndpoint['/assetMonitoring/d']!.postData).toHaveLength(2001);
    expect(rec.seen()).toBe(4);
  });
});

describe('DiscoverStats', () => {
  it('counts answers, changes and the average time between answers', () => {
    const s = new DiscoverStats();
    s.record('/a', 0, 'h1');
    s.record('/a', 5000, 'h1');
    s.record('/a', 10000, 'h2');
    s.record('/a', 15000, 'h1');
    s.record('/b', 1000, 'h9');
    const [a, b] = s.rows();
    expect(a).toMatchObject({ innerUrl: '/a', count: 4, distinctBodies: 2, changes: 2, lastChangeAt: 15000, avgIntervalSec: 5 });
    expect(b).toMatchObject({ innerUrl: '/b', count: 1, changes: 0, lastChangeAt: null, avgIntervalSec: null });
    expect(formatSummary(s.rows(), 3, 'data/raw')).toContain('5 getData answers, 3 bodies saved in data/raw');
  });
});

describe('pruneRaw', () => {
  it('deletes saved bodies older than the limit and keeps the index', async () => {
    const now = Date.now();
    const old = path.join(dir, 'old.json');
    const fresh = path.join(dir, 'fresh.json');
    const index = path.join(dir, INDEX_FILE);
    for (const f of [old, fresh, index]) fs.writeFileSync(f, '{}');
    const tenDaysAgo = (now - 10 * 24 * 3600 * 1000) / 1000;
    fs.utimesSync(old, tenDaysAgo, tenDaysAgo);
    fs.utimesSync(index, tenDaysAgo, tenDaysAgo);
    expect(await pruneRaw(dir, 7, now)).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(['fresh.json', INDEX_FILE].sort());
    expect(await pruneRaw(path.join(dir, 'missing'), 7, now)).toBe(0);
  });
});
