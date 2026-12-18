// The stale-data rule (SRW-FR-12) as a pure state machine, so it can be tested without a browser.
//
// Fresh = a recommendation frame has been seen and a live answer came within staleAfterMs.
// Not fresh for staleAfterMs (since the last fresh moment or the last reload): reload.
// Still not fresh staleAfterMs after that reload: data_stale (once), and keep reloading every staleAfterMs.
// Fresh again after data_stale: data_resumed.

export type StaleReason = 'NO_RECOMMENDATION_FRAME' | 'NO_LIVE_DATA';
export type StaleAction = { action: 'none' } | { action: 'reload'; stale?: StaleReason } | { action: 'resumed' };

export class Staleness {
  private phase: 'ok' | 'reloaded' | 'stale' = 'ok';
  /** The start, or the last reload this rule asked for. */
  private since: number;

  constructor(
    private readonly staleAfterMs: number,
    startedAt: number,
  ) {
    this.since = startedAt;
  }

  /**
   * Call every few seconds. `knowsFrames`, `lastLiveAt` and `cerebraSilent` come from the pipeline.
   * `cerebraSilent`: the frame was seen before, but no answer came since the last reload (Cerebra down).
   */
  tick(now: number, knowsFrames: boolean, lastLiveAt: number | null, cerebraSilent = false): StaleAction {
    const fresh = knowsFrames && lastLiveAt !== null && now - lastLiveAt < this.staleAfterMs;
    if (fresh) {
      const wasStale = this.phase === 'stale';
      this.phase = 'ok';
      return wasStale ? { action: 'resumed' } : { action: 'none' };
    }
    // Measured from the last good live answer (or the start, or the last reload, whichever is later).
    // Without a known frame, live answers don't count: the page may be on the wrong screen.
    const lastGood = knowsFrames && lastLiveAt !== null ? lastLiveAt : Number.NEGATIVE_INFINITY;
    if (now - Math.max(this.since, lastGood) < this.staleAfterMs) return { action: 'none' };
    this.since = now;
    if (this.phase === 'ok') {
      this.phase = 'reloaded';
      return { action: 'reload' };
    }
    if (this.phase === 'reloaded') {
      this.phase = 'stale';
      return { action: 'reload', stale: knowsFrames || cerebraSilent ? 'NO_LIVE_DATA' : 'NO_RECOMMENDATION_FRAME' };
    }
    return { action: 'reload' };
  }

  /**
   * Every reload restarts the timer (SRW-FR-20): the frames were just forgotten, and the page needs
   * time to load before it counts as stuck.
   */
  reloaded(now: number): void {
    this.since = Math.max(this.since, now);
  }

  get isStale(): boolean {
    return this.phase === 'stale';
  }
}
