// SRW_MODE=log (stage 2): keep the Process View open, read the setup and live answers, and log an event
// when the recommendation's text changes. The webhook (stage 3) is not built yet.
import fs from 'node:fs';
import path from 'node:path';
import { firstPage, openContext } from './browser';
import type { Config } from './config';
import { createRecorder, pruneRaw } from './discover';
import { watcherEvent, type WatchEvent } from './events';
import { parseGetData, safeUrl } from './getdata';
import { watchSignIn } from './login-check';
import { Pipeline } from './pipeline';
import { JsonlSink } from './sinks/jsonl';
import { Staleness } from './staleness';
import { StateStore } from './state';

const TICK_MS = 5000;
const SKIP_LOG_EVERY_MS = 60_000;

export async function runWatch(cfg: Config): Promise<never> {
  await fs.promises.mkdir(cfg.dataDir, { recursive: true });
  const store = await StateStore.load(path.join(cfg.dataDir, 'state.json'));
  const sink = new JsonlSink(path.join(cfg.dataDir, 'events.jsonl'));
  const pipeline = new Pipeline({ watch: cfg.watch, watcher: cfg.watcherName, emitInitial: cfg.emitInitial }, store, sink);
  const event = (type: Parameters<typeof watcherEvent>[0], extra: Record<string, unknown> = {}): WatchEvent =>
    watcherEvent(type, cfg.watcherName, new Date(), extra);

  let recorder: ReturnType<typeof createRecorder> | null = null;
  if (cfg.saveRaw) {
    const rawDir = path.join(cfg.dataDir, 'raw');
    await fs.promises.mkdir(rawDir, { recursive: true });
    await pruneRaw(rawDir, cfg.rawKeepDays);
    recorder = createRecorder(rawDir);
  }

  console.log(`[watch] mode ${cfg.mode}: the text after "${cfg.watch.anchorLabel}" on ${safeUrl(cfg.cerebraUrl)}`);
  console.log(`[watch] events in ${sink.file}. Ctrl+C to stop.`);
  await pipeline.emit([event('watcher_started', { mode: cfg.mode })]);

  const context = await openContext(cfg, { headless: cfg.headless });
  const page = await firstPage(context);

  let stopping = false;
  const timers: NodeJS.Timeout[] = [];
  const signIn = watchSignIn(page, () =>
    void stop(2, 'LOGIN_PAGE', {
      first: [
        event('session_expired', {
          reason: 'LOGIN_PAGE',
          detail: 'The Process View was sent to the Microsoft sign-in page. Run npm run login, then start the watcher.',
        }),
      ],
    }),
  );
  const stop = async (code: number, reason: string, opts: { first?: WatchEvent[]; detail?: string } = {}): Promise<never> => {
    if (!stopping) {
      stopping = true;
      timers.forEach(clearInterval);
      signIn.stop();
      context.removeAllListeners('response');
      await Promise.race([
        pipeline
          .emit([...(opts.first ?? []), event('watcher_stopped', { reason, ...(opts.detail ? { detail: opts.detail } : {}) })])
          .catch(() => undefined),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
      await recorder?.flush();
      await context.close().catch(() => undefined);
      process.exit(code);
    }
    return new Promise<never>(() => undefined);
  };

  const lastSkipLog = new Map<string, number>();
  const skip = (endpoint: string, why: string) => {
    const now = Date.now();
    if (now - (lastSkipLog.get(endpoint) ?? 0) < SKIP_LOG_EVERY_MS) return;
    lastSkipLog.set(endpoint, now);
    console.warn(`[watch] skipped an answer from ${endpoint}: ${why}`);
  };

  context.on('response', (r) => {
    recorder?.onResponse(r);
    const ref = parseGetData(r.url());
    if (!ref || !pipeline.kindOf(ref.endpoint)) return;
    const at = new Date();
    void (async () => {
      if (!r.ok()) return skip(ref.endpoint, `status ${r.status()}`);
      let body: unknown;
      try {
        body = JSON.parse((await r.body()).toString('utf8'));
      } catch {
        return skip(ref.endpoint, 'not JSON, or cut off');
      }
      await pipeline.handle(ref.endpoint, body, at);
    })().catch((e: Error) => {
      // For example the state can't be saved: a watcher that can't remember would send repeats (SDLC §4.6).
      console.error(`[watch] stopping: ${e.message}`);
      void stop(1, 'ERROR', { detail: e.message });
    });
  });

  context.on('close', () => void stop(1, 'BROWSER_CLOSED'));
  process.on('SIGINT', () => void stop(0, 'SIGINT'));
  process.on('SIGTERM', () => void stop(0, 'SIGTERM'));

  const reload = (why: string) => {
    if (stopping) return;
    console.log(`[watch] reloading the page (${why})`);
    page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 }).catch((e: Error) => {
      console.warn(`[watch] reload failed: ${e.message.split('\n')[0]}`);
    });
  };

  page.goto(cfg.cerebraUrl, { waitUntil: 'domcontentloaded', timeout: 120_000 }).then(
    () => signIn.check(),
    (e: Error) => console.warn(`[watch] could not open the Process View: ${e.message.split('\n')[0]}. The stale rule will retry.`),
  );

  const staleAfterMs = cfg.staleAfterSec * 1000;
  const staleness = new Staleness(staleAfterMs, Date.now());
  timers.push(
    setInterval(() => {
      if (stopping) return;
      const act = staleness.tick(Date.now(), pipeline.knowsFrames, pipeline.lastLiveAt);
      if (act.action === 'resumed') {
        void pipeline.emit([event('data_resumed')]);
      } else if (act.action === 'reload') {
        if (!pipeline.knowsFrames) {
          console.warn(
            `[watch] no "${cfg.watch.anchorLabel}" frame seen yet. CEREBRA_URL must open the Process View itself (copy the address bar while it is on screen), not the Cerebra home page.`,
          );
        }
        if (act.stale) {
          const detail =
            act.stale === 'NO_RECOMMENDATION_FRAME'
              ? `No "${cfg.watch.anchorLabel}" frame on the page. Is CEREBRA_URL the Process View's own address?`
              : `No live answer from Cerebra for ${cfg.staleAfterSec} s.`;
          void pipeline.emit([event('data_stale', { reason: act.stale, detail })]);
        }
        reload(act.stale ? `stale: ${act.stale}` : 'no fresh data');
      }
    }, TICK_MS),
  );
  if (cfg.setupReloadMin > 0) {
    timers.push(setInterval(() => reload(`every ${cfg.setupReloadMin} min, to read the setup text again`), cfg.setupReloadMin * 60_000));
  }
  return new Promise<never>(() => undefined);
}
