// The writer for Write_inhibit (SRW-FR-19, SRW-E15). It holds one value, not a queue: it keeps the value
// it wants and the last value the gateway accepted, and sends when they differ. In log mode it logs the
// same decisions as a dry run and sends nothing (SRW-E18).
import { watcherEvent, type WatchEvent } from '../events';
import type { InhibitDecision } from '../inhibit';

export interface WriterOptions {
  mode: 'log' | 'write';
  url: string | null;
  token: string | null;
  timeoutMs: number;
  watcher: string;
  /** Where inhibit_write events go: the pipeline's emit, so the log keeps its order. */
  emit: (events: WatchEvent[]) => Promise<void>;
  /** Waits after a failure; the last one repeats. SDLC: 1 s, 5 s, 30 s, then every 30 s. */
  backoffMs?: number[];
  /** How long a stop may spend writing false (SRW-E19). */
  stopBudgetMs?: number;
}

type SendResult = { ok: true; status: number } | { ok: false; status?: number; detail: string };

const BACKOFF_MS = [1000, 5000, 30_000];
const STOP_BUDGET_MS = 10_000;

export class InhibitWriter {
  private wanted: InhibitDecision | null = null;
  private acceptedValue: boolean | null = null;
  private running: Promise<void> | null = null;
  private failures = 0;
  private attempt = 0;
  private wake: (() => void) | null = null;
  private stopped = false;

  constructor(private readonly opts: WriterOptions) {
    if (opts.mode === 'write' && (!opts.url || !opts.token)) throw new Error('write mode needs WRITE_URL and WRITE_TOKEN');
  }

  /** The last value the gateway accepted in this run (or logged, in log mode). Null until the first one. */
  get accepted(): boolean | null {
    return this.acceptedValue;
  }

  /** Never waits: reading and the log go on while the writer works (SRW-NFR-5). Null = nothing decided yet. */
  want(decision: InhibitDecision | null): void {
    if (this.stopped || decision === null) return;
    this.wanted = decision;
    if (decision.value !== this.acceptedValue) this.kick();
  }

  /** Resolves when nothing is being sent or waited for. For tests and the stop. */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  /**
   * On every stop: false, unless the gateway already has false (SRW-FR-18). Tries for up to stopBudgetMs,
   * then gives up. An in-flight request is let finish first, so an old true can't land after the false.
   */
  async stop(reason: string): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const decision: InhibitDecision = { value: false, reason };
    this.wanted = decision;
    const deadline = Date.now() + (this.opts.stopBudgetMs ?? STOP_BUDGET_MS);
    this.wake?.();
    if (this.running) await withTimeout(this.running, deadline - Date.now());
    if (this.acceptedValue === false) return;

    if (this.opts.mode === 'log') {
      this.acceptedValue = false;
      return this.log(decision, { result: 'dry_run' });
    }
    let attempt = 0;
    let last: SendResult | null = null;
    while (Date.now() < deadline) {
      attempt += 1;
      last = await this.send(false, Math.min(this.opts.timeoutMs, Math.max(1, deadline - Date.now())));
      if (last.ok) {
        this.acceptedValue = false;
        return this.log(decision, { result: 'ok', status: last.status, attempt });
      }
      if (Date.now() + 1000 >= deadline) break;
      await delay(1000);
    }
    const failed = last && !last.ok ? last : { status: undefined, detail: 'no time left' };
    return this.log(decision, {
      result: 'failed',
      ...(failed.status !== undefined ? { status: failed.status } : {}),
      attempt,
      detail: `${failed.detail}. Gave up: the watcher is stopping`,
    });
  }

  private kick(): void {
    if (this.running) return;
    this.running = this.loop().finally(() => {
      this.running = null;
      // A want() that came while the loop was ending must not be lost.
      if (!this.stopped && this.wanted && this.wanted.value !== this.acceptedValue) this.kick();
    });
  }

  private async loop(): Promise<void> {
    while (!this.stopped && this.wanted && this.wanted.value !== this.acceptedValue) {
      const decision = this.wanted;
      if (this.opts.mode === 'log') {
        this.acceptedValue = decision.value;
        await this.log(decision, { result: 'dry_run' });
        continue;
      }
      this.attempt += 1;
      const r = await this.send(decision.value, this.opts.timeoutMs);
      if (r.ok) {
        this.acceptedValue = decision.value;
        await this.log(decision, { result: 'ok', status: r.status, attempt: this.attempt });
        this.failures = 0;
        this.attempt = 0;
        continue;
      }
      // Logged once per run of failures, so a gateway that is down for an hour doesn't fill the log.
      if (this.failures === 0) {
        await this.log(decision, { result: 'failed', ...(r.status !== undefined ? { status: r.status } : {}), attempt: this.attempt, detail: r.detail });
      }
      const backoff = this.opts.backoffMs ?? BACKOFF_MS;
      const wait = backoff[Math.min(this.failures, backoff.length - 1)] ?? 30_000;
      this.failures += 1;
      if (!this.stopped) await this.sleep(wait);
    }
  }

  private async send(value: boolean, timeoutMs: number): Promise<SendResult> {
    try {
      const res = await fetch(this.opts.url as string, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.opts.token}` },
        body: JSON.stringify(value),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.arrayBuffer().catch(() => undefined);
      return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, detail: `the gateway answered ${res.status}` };
    } catch (e) {
      return { ok: false, detail: describeError(e) };
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  private async log(decision: InhibitDecision, result: Record<string, unknown>): Promise<void> {
    const ev = watcherEvent('inhibit_write', this.opts.watcher, new Date(), {
      value: decision.value,
      reason: decision.reason,
      ...(decision.key !== undefined ? { key: decision.key, version: decision.version, text: decision.text } : {}),
      ...result,
    });
    await this.opts.emit([ev]).catch(() => undefined);
  }
}

/** Never the address or the token: only what kind of failure it was (SDLC §4.3). */
function describeError(e: unknown): string {
  const err = e as { name?: string; cause?: { code?: unknown } } | null;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'no answer in time';
  const code = err?.cause?.code;
  return typeof code === 'string' && /^[A-Z_]+$/.test(code) ? `network error (${code})` : 'network error';
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

/** Waits for `p`, at most `ms`, and leaves no timer behind. */
async function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([p.catch(() => undefined), new Promise((r) => (timer = setTimeout(r, Math.max(0, ms))))]);
  clearTimeout(timer);
}
