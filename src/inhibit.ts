// The value for Write_inhibit (SDLC §4.2, SRW-FR-17 and FR-18). Pure, so every rule has a test.

/** What one recommendation frame shows now, as the pipeline last decided it. */
export interface Shown {
  key: string;
  version: number;
  text: string;
}

export interface InhibitDecision {
  value: boolean;
  /** RECOMMENDATION when a text decided it, otherwise why the watcher can't see: NO_LIVE_DATA, LOGIN_PAGE, SIGINT… */
  reason: string;
  key?: string;
  version?: number;
  text?: string;
}

/** "Inhibit operator…" → true. Any case, after leading spaces. "Do not inhibit…" → false. */
export function startsWithPrefix(text: string, prefix: string): boolean {
  const p = prefix.trim().toLowerCase();
  return p !== '' && text.trimStart().toLowerCase().startsWith(p);
}

/**
 * `blind` is set while the watcher can't see the recommendation (data_stale, session_expired, stopping):
 * then the value is false (SRW-D9). Null when nothing is decided since the start: nothing is written yet.
 */
export function decideInhibit(shown: Shown[], prefix: string, blind: string | null): InhibitDecision | null {
  if (blind) return { value: false, reason: blind };
  if (shown.length === 0) return null;
  const hit = shown.find((s) => startsWithPrefix(s.text, prefix));
  const by = hit ?? shown[0]!;
  return { value: hit !== undefined, reason: 'RECOMMENDATION', key: by.key, version: by.version, text: by.text };
}
