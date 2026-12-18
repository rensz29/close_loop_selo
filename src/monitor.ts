// npm start / npm run discover: discover (stage 1) or log (stage 2). Webhook mode comes in stage 3.
import './env';
import fs from 'node:fs';
import path from 'node:path';
import { firstPage, openContext } from './browser';
import { ConfigError, loadConfig, MODES, type Config, type Mode } from './config';
import { createRecorder, formatSummary, pruneRaw } from './discover';
import { safeUrl } from './getdata';
import { watchSignIn } from './login-check';
import { runWatch } from './watch';

// A closed console (a pipe that went away, a detached terminal) must not stop the watcher:
// every event is in the log file. Without this, the next console line crashes it with EPIPE.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);

const SUMMARY_EVERY_MS = 60_000;
const FIRST_ANSWER_WARN_MS = 90_000;

function parseArgs(argv: string[]): { mode?: Mode; minutes?: number } {
  const out: { mode?: Mode; minutes?: number } = {};
  for (const arg of argv) {
    const [key, value] = arg.split('=', 2);
    if (key === '--mode' && value && (MODES as readonly string[]).includes(value)) out.mode = value as Mode;
    else if (key === '--minutes' && value && /^\d+$/.test(value) && Number(value) > 0) out.minutes = Number(value);
    else throw new Error(`Unknown argument "${arg}". Use --mode=discover|log|webhook and --minutes=N`);
  }
  return out;
}

async function runDiscover(cfg: Config, minutes: number | undefined): Promise<never> {
  const rawDir = path.join(cfg.dataDir, 'raw');
  await fs.promises.mkdir(rawDir, { recursive: true });
  const pruned = await pruneRaw(rawDir, cfg.rawKeepDays);
  if (pruned > 0) console.log(`[discover] deleted ${pruned} saved answers older than ${cfg.rawKeepDays} days`);

  const context = await openContext(cfg, { headless: cfg.headless });
  const recorder = createRecorder(rawDir);
  context.on('response', (r) => recorder.onResponse(r));
  const page = await firstPage(context);

  let stopping = false;
  const timers: NodeJS.Timeout[] = [];
  const signIn = watchSignIn(page, () =>
    void stop(2, 'The Process View was sent to the Microsoft sign-in page. Run npm run login, then npm run discover.'),
  );
  const stop = async (code: number, message: string): Promise<never> => {
    if (!stopping) {
      stopping = true;
      timers.forEach(clearTimeout);
      signIn.stop();
      context.removeAllListeners('response'); // so the final summary and the index agree
      await Promise.race([recorder.flush(), new Promise((r) => setTimeout(r, 5000))]);
      console.log(formatSummary(recorder.stats.rows(), recorder.saved(), rawDir));
      await context.close().catch(() => undefined);
      console.log(message);
      process.exit(code);
    }
    return new Promise<never>(() => undefined);
  };
  context.on('close', () => void stop(1, 'The browser closed.'));
  process.on('SIGINT', () => void stop(0, 'Stopped.'));
  process.on('SIGTERM', () => void stop(0, 'Stopped.'));

  console.log(`[discover] opening ${safeUrl(cfg.cerebraUrl)} (${cfg.headless ? 'no window' : 'visible window'})`);
  console.log(`[discover] saving getData answers in ${rawDir}. Ctrl+C to stop${minutes ? `, or it stops after ${minutes} min` : ''}.`);
  try {
    await page.goto(cfg.cerebraUrl, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  } catch (e) {
    return stop(1, `Could not open the Process View: ${(e as Error).message.split('\n')[0]}`);
  }
  signIn.check();

  timers.push(setInterval(() => console.log(formatSummary(recorder.stats.rows(), recorder.saved(), rawDir)), SUMMARY_EVERY_MS));
  timers.push(
    setTimeout(async () => {
      if (recorder.seen() === 0) {
        const title = await page.title().catch(() => '?');
        console.warn(`[discover] no getData answer yet. The page is at ${safeUrl(page.url())} ("${title}"). Is this the Process View, and is the sign-in still valid?`);
      }
    }, FIRST_ANSWER_WARN_MS),
  );
  if (minutes) timers.push(setTimeout(() => void stop(0, `Done: ${minutes} min.`), minutes * 60_000));
  return new Promise<never>(() => undefined);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(process.env, { mode: args.mode });
  if (cfg.mode === 'discover') await runDiscover(cfg, args.minutes);
  if (cfg.mode === 'webhook') {
    console.error('SRW_MODE=webhook belongs to stage 3 and isn\'t built yet. Use SRW_MODE=log.');
    process.exit(1);
  }
  await runWatch(cfg);
}

main().catch((e) => {
  console.error(e instanceof ConfigError ? `${e.message}\nCopy .env.example to .env and fill it in.` : (e as Error).message);
  process.exit(1);
});
