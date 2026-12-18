// One answer in → events out, the same for the live watcher and for replay (SDLC §4.1, §4.2).
// Order of writing: the events go to the log first, then the state is saved (§4.2, rule 5).
import type { WatchConfig } from './config';
import { recommendationEvent, type WatchEvent } from './events';
import type { Shown } from './inhibit';
import { currentRecommendations, findFrames, liveLabels, type Frame, type LiveLabel } from './recommendation';
import type { JsonlSink } from './sinks/jsonl';
import type { StateStore } from './state';

/** Only the recommendation's text decides a change (owner, 18 Dec: "watch only the recommendation"). */
export const COMPARED_FIELDS = ['text'];

export type AnswerKind = 'setup' | 'live';

export function sameEndpoint(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

export class Pipeline {
  private readonly framesByScreen = new Map<string, Frame[]>();
  private labels: Map<string, LiveLabel> | null = null;
  /** What each frame shows now, as last decided. Kept over a reload until the new page load decides. */
  private readonly shown = new Map<string, Shown>();
  private replaceShown = false;
  private framesEverSeen = false;
  private answersSinceReset = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** When the last live answer was read (ms), for the stale rule. */
  lastLiveAt: number | null = null;

  constructor(
    private readonly opts: { watch: WatchConfig; watcher: string; emitInitial: boolean },
    private readonly store: StateStore,
    private readonly sink: JsonlSink,
  ) {}

  kindOf(endpoint: string): AnswerKind | null {
    if (sameEndpoint(endpoint, this.opts.watch.setupEndpoint)) return 'setup';
    if (sameEndpoint(endpoint, this.opts.watch.liveEndpoint)) return 'live';
    return null;
  }

  /** True once a setup answer has shown at least one recommendation frame. */
  get knowsFrames(): boolean {
    return [...this.framesByScreen.values()].some((f) => f.length > 0);
  }

  /**
   * The frame was seen in this run, and Cerebra has sent no setup or live answer since the last reload:
   * Cerebra is silent, not on the wrong screen (the stale reason is NO_LIVE_DATA, not NO_RECOMMENDATION_FRAME).
   */
  get silentSinceReload(): boolean {
    return this.framesEverSeen && this.answersSinceReset === 0;
  }

  /** The text each frame shows now (for Write_inhibit, SDLC §4.2). Empty until the first decision. */
  get shownNow(): Shown[] {
    return [...this.shown.values()];
  }

  /**
   * Before a reload (SRW-FR-20): forget the frames and labels, so a page that comes back on another
   * screen is never taken for the Process View. The saved state and what was last shown are kept;
   * the new page load replaces what was shown once it decides. In the queue, so answers keep their order.
   */
  resetPage(): Promise<void> {
    const run = this.queue.then(() => {
      this.framesByScreen.clear();
      this.labels = null;
      this.replaceShown = true;
      this.answersSinceReset = 0;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Handles answers one at a time, in the order they were given. */
  handle(endpoint: string, body: unknown, at: Date): Promise<WatchEvent[]> {
    const run = this.queue.then(() => this.process(endpoint, body, at));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Writes other events (started, stale, stopped…) in the same queue, so the log keeps their order. */
  emit(events: WatchEvent[]): Promise<void> {
    const run = this.queue.then(() => this.sink.write(events));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async process(endpoint: string, body: unknown, at: Date): Promise<WatchEvent[]> {
    const kind = this.kindOf(endpoint);
    if (!kind) return [];
    this.answersSinceReset += 1;
    let frames: Frame[];
    if (kind === 'setup') {
      frames = findFrames(body, this.opts.watch.anchorLabel, this.opts.watch.screens);
      for (const screenId of screensIn(body)) {
        this.framesByScreen.set(screenId, frames.filter((f) => f.screenId === screenId));
      }
      if (frames.length > 0) this.framesEverSeen = true;
      // Until the first live answer, what the screen shows isn't known: a live label may be in force.
      // Deciding from the setup text alone would report a false change after every restart (§4.2, rule 6).
      if (this.labels === null) return [];
    } else {
      this.labels = liveLabels(body);
      this.lastLiveAt = at.getTime();
      frames = [...this.framesByScreen.values()].flat();
    }

    const events: WatchEvent[] = [];
    const recs = currentRecommendations(frames, this.labels);
    if (recs.length > 0 && this.replaceShown) {
      this.shown.clear();
      this.replaceShown = false;
    }
    for (const rec of recs) {
      const snapshot = { screenId: rec.screenId, groupId: rec.groupId, text: rec.text, source: rec.source, ocIds: rec.ocIds };
      const obs = this.store.observe(rec.key, snapshot, COMPARED_FIELDS, at);
      this.shown.set(rec.key, { key: rec.key, version: obs.version, text: rec.text });
      const base = { watcher: this.opts.watcher, at, endpoint, key: rec.key, version: obs.version };
      if (obs.kind === 'initial' && this.opts.emitInitial) {
        events.push(recommendationEvent({ ...base, kind: 'initial', current: obs.current }));
      } else if (obs.kind === 'changed') {
        events.push(recommendationEvent({ ...base, kind: 'changed', current: obs.current, previous: obs.previous, changes: obs.changes }));
      }
    }
    await this.sink.write(events);
    await this.store.save();
    return events;
  }
}

/** The screen ids a setup answer covers (objects under hmiOperatingUnitGraphics). */
function screensIn(setupJson: unknown): string[] {
  const graphics = (setupJson as { data?: { hmiOperatingUnitGraphics?: unknown } } | null)?.data?.hmiOperatingUnitGraphics;
  if (typeof graphics !== 'object' || graphics === null || Array.isArray(graphics)) return [];
  return Object.entries(graphics)
    .filter(([, v]) => typeof v === 'object' && v !== null && !Array.isArray(v))
    .map(([k]) => k);
}
