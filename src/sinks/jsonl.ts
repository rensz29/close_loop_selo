// data/events.jsonl and the console (SRW-FR-9). The log is also the webhook's outbox (SRW-E7).
import fs from 'node:fs';
import path from 'node:path';
import type { WatchEvent } from '../events';

export class JsonlSink {
  constructor(
    readonly file: string,
    private readonly print: (line: string) => void = (line) => console.log(line),
  ) {}

  /** Appends all events in one write, then prints one line each. */
  async write(events: WatchEvent[]): Promise<void> {
    if (events.length === 0) return;
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    await fs.promises.appendFile(this.file, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    for (const e of events) this.print(consoleLine(e));
  }
}

export function consoleLine(e: WatchEvent): string {
  const time = new Date(e.ts).toTimeString().slice(0, 8);
  const quote = (v: unknown) => `"${String(v).length > 120 ? `${String(v).slice(0, 119)}…` : String(v)}"`;
  switch (e.type) {
    case 'recommendation_initial':
      return `[watch] ${time} ${e.key} (v${e.version}) shows ${quote(e.text)}`;
    case 'recommendation_changed': {
      const c = (e.changes as Record<string, { old: unknown; new: unknown }> | undefined)?.text;
      return `[watch] ${time} ${e.key} CHANGED (v${e.version}): ${quote(c?.old)} → ${quote(c?.new)}`;
    }
    default:
      return `[watch] ${time} ${e.type}${e.reason ? ` (${String(e.reason)})` : ''}${e.detail ? `: ${String(e.detail)}` : ''}`;
  }
}
