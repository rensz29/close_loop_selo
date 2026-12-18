// One answer in → events out, the same for the live watcher and for replay (SDLC §4.1, §4.2).
// Order of writing: the events go to the log first, then the state is saved (§4.2, rule 5).
import type { WatchConfig } from './config';
import { recommendationEvent, type WatchEvent } from './events';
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
    let frames: Frame[];
    if (kind === 'setup') {
      frames = findFrames(body, this.opts.watch.anchorLabel, this.opts.watch.screens);
      for (const screenId of screensIn(body)) {
        this.framesByScreen.set(screenId, frames.filter((f) => f.screenId === screenId));
      }
      // Until the first live answer, what the screen shows isn't known: a live label may be in force.
      // Deciding from the setup text alone would report a false change after every restart (§4.2, rule 6).
      if (this.labels === null) return [];
    } else {
      this.labels = liveLabels(body);
      this.lastLiveAt = at.getTime();
      frames = [...this.framesByScreen.values()].flat();
    }

    const events: WatchEvent[] = [];
    for (const rec of currentRecommendations(frames, this.labels)) {
      const snapshot = { screenId: rec.screenId, groupId: rec.groupId, text: rec.text, source: rec.source, ocIds: rec.ocIds };
      const obs = this.store.observe(rec.key, snapshot, COMPARED_FIELDS, at);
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
