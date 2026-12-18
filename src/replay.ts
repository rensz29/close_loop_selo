// npm run replay -- <folder> [--out=<dir>] (SRW-FR-14): saved answers (a discover folder, with its
// index.jsonl) through the same steps as the watcher, without a browser and without the gateway: it never writes Write_inhibit.
// It writes to its own folder, never to the watcher's state.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_WATCH_FILE, parseWatch } from './config';
import { INDEX_FILE, type IndexEntry } from './discover';
import type { WatchEvent } from './events';
import { Pipeline } from './pipeline';
import { JsonlSink } from './sinks/jsonl';
import { StateStore } from './state';

export interface ReplayResult {
  outDir: string;
  answers: { setup: number; live: number };
  events: WatchEvent[];
  finalText: Record<string, string>;
}

export async function replay(folder: string, outDir: string, opts: { watchFile?: string; quiet?: boolean } = {}): Promise<ReplayResult> {
  const parsed = parseWatch(JSON.parse(await fs.promises.readFile(opts.watchFile ?? DEFAULT_WATCH_FILE, 'utf8')));
  if (!parsed.watch) throw new Error(`watch.json: ${parsed.problems.join('; ')}`);

  const indexText = await fs.promises.readFile(path.join(folder, INDEX_FILE), 'utf8').catch(() => {
    throw new Error(`${path.join(folder, INDEX_FILE)} not found: replay needs a folder made by npm run discover`);
  });
  const entries = indexText
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as IndexEntry)
    .sort((a, b) => a.seq - b.seq);

  await fs.promises.mkdir(outDir, { recursive: true });
  const store = await StateStore.load(path.join(outDir, 'state.json'));
  const sink = new JsonlSink(path.join(outDir, 'events.jsonl'), opts.quiet ? () => undefined : undefined);
  const pipeline = new Pipeline({ watch: parsed.watch, watcher: 'replay', emitInitial: true }, store, sink);

  const answers = { setup: 0, live: 0 };
  const events: WatchEvent[] = [];
  for (const e of entries) {
    const kind = pipeline.kindOf(e.endpoint);
    if (!kind || !e.file || e.json === false || e.status < 200 || e.status > 299) continue;
    const body = JSON.parse(await fs.promises.readFile(path.join(folder, e.file), 'utf8')) as unknown;
    answers[kind]++;
    events.push(...(await pipeline.handle(e.endpoint, body, new Date(e.ts))));
  }

  const finalText: Record<string, string> = {};
  for (const ev of events) finalText[String(ev.key)] = String(ev.text);
  return { outDir, answers, events, finalText };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const folder = args.find((a) => !a.startsWith('--'));
  const outArg = args.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  if (!folder) throw new Error('Usage: npm run replay -- <folder made by discover> [--out=<dir>]');
  const outDir = outArg ?? path.join('data', 'replay', new Date().toISOString().replace(/[:.]/g, '-'));
  const r = await replay(folder, outDir);
  const byType: Record<string, number> = {};
  for (const e of r.events) byType[e.type] = (byType[e.type] ?? 0) + 1;
  console.log(`\n[replay] ${r.answers.setup} setup and ${r.answers.live} live answers from ${folder}`);
  console.log(`[replay] events: ${Object.entries(byType).map(([t, n]) => `${n} ${t}`).join(', ') || 'none'} → ${path.join(r.outDir, 'events.jsonl')}`);
  for (const [key, text] of Object.entries(r.finalText)) console.log(`[replay] ${key} ends on "${text}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e: Error) => {
    console.error(e.message);
    process.exit(1);
  });
}
