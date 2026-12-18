// The last snapshot and change number of each key, kept on disk (SRW-FR-8, SRW-E5).
import fs from 'node:fs';
import path from 'node:path';

export type Snapshot = Record<string, unknown>;

export interface KeyState {
  version: number;
  snapshot: Snapshot;
  since: string;
}

interface StateFile {
  format: 1;
  keys: Record<string, KeyState>;
}

export type Observation =
  | { kind: 'initial'; version: number; current: Snapshot }
  | { kind: 'same'; version: number }
  | { kind: 'changed'; version: number; previous: Snapshot; current: Snapshot; changes: Record<string, { old: unknown; new: unknown }> };

export class StateStore {
  private dirty = false;

  private constructor(
    private readonly file: string,
    private readonly keys: Record<string, KeyState>,
  ) {}

  /** Missing file: empty. Unreadable file: kept aside as state.json.bad-<time>, then empty (SDLC §4.6). */
  static async load(file: string): Promise<StateStore> {
    let text: string;
    try {
      text = await fs.promises.readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new StateStore(file, {});
      throw e;
    }
    try {
      const parsed = JSON.parse(text) as StateFile;
      if (parsed?.format !== 1 || typeof parsed.keys !== 'object' || parsed.keys === null) throw new Error('unknown format');
      return new StateStore(file, parsed.keys);
    } catch {
      const aside = `${file}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await fs.promises.rename(file, aside);
      console.error(`[state] ${path.basename(file)} was unreadable and is kept as ${path.basename(aside)}. Starting fresh.`);
      return new StateStore(file, {});
    }
  }

  get(key: string): KeyState | undefined {
    return this.keys[key];
  }

  /** Compares `snapshot` with the last one for `key` on `compare` fields, and records it. */
  observe(key: string, snapshot: Snapshot, compare: string[], at: Date): Observation {
    const last = this.keys[key];
    if (!last) {
      this.keys[key] = { version: 1, snapshot, since: at.toISOString() };
      this.dirty = true;
      return { kind: 'initial', version: 1, current: snapshot };
    }
    const changes: Record<string, { old: unknown; new: unknown }> = {};
    for (const field of compare) {
      if (!sameValue(last.snapshot[field], snapshot[field])) changes[field] = { old: last.snapshot[field], new: snapshot[field] };
    }
    if (Object.keys(changes).length === 0) {
      if (!sameValue(last.snapshot, snapshot)) {
        last.snapshot = snapshot; // keep details that are not compared up to date, without an event
        this.dirty = true;
      }
      return { kind: 'same', version: last.version };
    }
    const previous = last.snapshot;
    this.keys[key] = { version: last.version + 1, snapshot, since: at.toISOString() };
    this.dirty = true;
    return { kind: 'changed', version: last.version + 1, previous, current: snapshot, changes };
  }

  /** Written to a temp file, then renamed, so a crash never leaves half a file. */
  async save(): Promise<void> {
    if (!this.dirty) return;
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const body: StateFile = { format: 1, keys: this.keys };
    await fs.promises.writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`);
    await fs.promises.rename(tmp, this.file);
    this.dirty = false;
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
