// Stage 1, discover mode (SRW-FR-13): save getData answers as received, to find where the
// live recommendation is and how often the page asks for it (SRW-P2).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'playwright';
import { parseGetData } from './getdata';

export const INDEX_FILE = 'index.jsonl';
const POST_DATA_MAX = 2000;

/** One line of data/raw/index.jsonl: one per getData answer, saved or not. */
export interface IndexEntry {
  seq: number;
  ts: string;
  endpoint: string;
  innerUrl: string;
  method: string;
  status: number;
  postData?: string;
  /** The file holding this body. A repeat of the previous body for the same innerUrl points at the earlier file. */
  file?: string;
  sameAsPrevious?: boolean;
  bytes?: number;
  json?: boolean;
  error?: string;
}

/** `2026-12-18T06-02-11-204Z_000042_assetMonitoring_getHmiParameters.json` (safe on Windows too). */
export function rawFileName(at: Date, seq: number, endpoint: string): string {
  const stamp = at.toISOString().replace(/[:.]/g, '-');
  const name = endpoint.replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'root';
  return `${stamp}_${String(seq).padStart(6, '0')}_${name}.json`;
}

/** Deletes saved bodies older than keepDays (RAW_KEEP_DAYS). The index is kept. Returns how many were deleted. */
export async function pruneRaw(dir: string, keepDays: number, now = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return 0;
  }
  const cutoff = now - keepDays * 24 * 3600 * 1000;
  let deleted = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    const st = await fs.promises.stat(file);
    if (st.mtimeMs < cutoff) {
      await fs.promises.unlink(file);
      deleted++;
    }
  }
  return deleted;
}

export interface StatsRow {
  innerUrl: string;
  count: number;
  distinctBodies: number;
  changes: number;
  firstAt: number;
  lastAt: number;
  lastChangeAt: number | null;
  avgIntervalSec: number | null;
}

/** Per inner URL: how often it is asked for, and how often its answer changes. */
export class DiscoverStats {
  private readonly byUrl = new Map<
    string,
    { count: number; hashes: Set<string>; lastHash: string; changes: number; firstAt: number; lastAt: number; lastChangeAt: number | null }
  >();

  record(innerUrl: string, at: number, hash: string): void {
    const row = this.byUrl.get(innerUrl);
    if (!row) {
      this.byUrl.set(innerUrl, { count: 1, hashes: new Set([hash]), lastHash: hash, changes: 0, firstAt: at, lastAt: at, lastChangeAt: null });
      return;
    }
    row.count++;
    row.hashes.add(hash);
    if (hash !== row.lastHash) {
      row.changes++;
      row.lastChangeAt = at;
      row.lastHash = hash;
    }
    row.lastAt = at;
  }

  rows(): StatsRow[] {
    return [...this.byUrl.entries()]
      .map(([innerUrl, r]) => ({
        innerUrl,
        count: r.count,
        distinctBodies: r.hashes.size,
        changes: r.changes,
        firstAt: r.firstAt,
        lastAt: r.lastAt,
        lastChangeAt: r.lastChangeAt,
        avgIntervalSec: r.count > 1 ? (r.lastAt - r.firstAt) / 1000 / (r.count - 1) : null,
      }))
      .sort((a, b) => b.count - a.count || a.innerUrl.localeCompare(b.innerUrl));
  }
}

export function formatSummary(rows: StatsRow[], saved: number, rawDir: string): string {
  const time = (ms: number | null) => (ms === null ? '—' : new Date(ms).toTimeString().slice(0, 8));
  const total = rows.reduce((n, r) => n + r.count, 0);
  const lines = [
    `[discover] ${time(Date.now())} — ${total} getData answers, ${saved} bodies saved in ${rawDir}`,
    '   count  bodies  changes     every  last change  request',
  ];
  for (const r of rows) {
    const every = r.avgIntervalSec === null ? '—' : `${r.avgIntervalSec.toFixed(1)} s`;
    const url = r.innerUrl.length > 100 ? `${r.innerUrl.slice(0, 99)}…` : r.innerUrl;
    lines.push(
      `  ${String(r.count).padStart(6)}  ${String(r.distinctBodies).padStart(6)}  ${String(r.changes).padStart(7)}  ${every.padStart(8)}  ${time(r.lastChangeAt).padStart(11)}  ${url}`,
    );
  }
  return lines.join('\n');
}

/**
 * Saves each getData answer under rawDir. A body is written once per change: an answer identical to the
 * previous one for the same inner URL is only listed in the index, pointing at the earlier file.
 */
export function createRecorder(rawDir: string) {
  const stats = new DiscoverStats();
  const lastByUrl = new Map<string, { hash: string; file: string }>();
  const pending = new Set<Promise<void>>();
  let seq = 0;
  let saved = 0;
  let indexWrite: Promise<void> = Promise.resolve();

  const appendIndex = (entry: IndexEntry) => {
    indexWrite = indexWrite.then(() =>
      fs.promises.appendFile(path.join(rawDir, INDEX_FILE), `${JSON.stringify(entry)}\n`),
    );
    return indexWrite;
  };

  async function handle(resp: Response): Promise<void> {
    const ref = parseGetData(resp.url());
    if (!ref) return;
    const at = new Date();
    const entry: IndexEntry = {
      seq: ++seq,
      ts: at.toISOString(),
      endpoint: ref.endpoint,
      innerUrl: ref.innerUrl,
      method: resp.request().method(),
      status: resp.status(),
    };
    const post = resp.request().postData();
    if (post) entry.postData = post.length > POST_DATA_MAX ? `${post.slice(0, POST_DATA_MAX)}…` : post;

    if (resp.ok()) {
      try {
        const body = await resp.body();
        const hash = crypto.createHash('sha256').update(body).digest('hex');
        entry.bytes = body.length;
        entry.json = isJson(body);
        stats.record(ref.innerUrl, at.getTime(), hash);
        const last = lastByUrl.get(ref.innerUrl);
        if (last && last.hash === hash) {
          entry.file = last.file;
          entry.sameAsPrevious = true;
        } else {
          const file = rawFileName(at, entry.seq, ref.endpoint);
          await fs.promises.writeFile(path.join(rawDir, file), body);
          lastByUrl.set(ref.innerUrl, { hash, file });
          entry.file = file;
          saved++;
        }
      } catch (e) {
        entry.error = `body not available: ${(e as Error).message.split('\n')[0]}`;
      }
    }
    await appendIndex(entry);
  }

  return {
    stats,
    onResponse(resp: Response): void {
      const p = handle(resp).catch((e) => console.error(`[discover] could not record an answer: ${(e as Error).message}`));
      pending.add(p);
      void p.finally(() => pending.delete(p));
    },
    seen: () => seq,
    saved: () => saved,
    async flush(): Promise<void> {
      await Promise.all([...pending]);
      await indexWrite;
    },
  };
}

function isJson(body: Buffer): boolean {
  try {
    JSON.parse(body.toString('utf8'));
    return true;
  } catch {
    return false;
  }
}
