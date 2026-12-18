import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StateStore } from '../src/state';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srw-state-'));
  file = path.join(dir, 'state.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const at = new Date('2026-12-18T06:00:00Z');

describe('StateStore.observe', () => {
  it('first sight, same, changed — compared fields only', async () => {
    const s = await StateStore.load(file);
    expect(s.observe('k', { text: 'A', source: 'setup' }, ['text'], at)).toEqual({ kind: 'initial', version: 1, current: { text: 'A', source: 'setup' } });
    expect(s.observe('k', { text: 'A', source: 'setup' }, ['text'], at)).toEqual({ kind: 'same', version: 1 });
    // a field that is not compared changes: no event, but the stored details follow
    expect(s.observe('k', { text: 'A', source: 'live' }, ['text'], at)).toEqual({ kind: 'same', version: 1 });
    expect(s.get('k')?.snapshot.source).toBe('live');
    expect(s.observe('k', { text: 'B', source: 'live' }, ['text'], at)).toEqual({
      kind: 'changed',
      version: 2,
      previous: { text: 'A', source: 'live' },
      current: { text: 'B', source: 'live' },
      changes: { text: { old: 'A', new: 'B' } },
    });
  });

  it('A → B → A → B is one first sight and three changes', async () => {
    const s = await StateStore.load(file);
    const kinds = ['A', 'B', 'A', 'B'].map((text) => s.observe('k', { text }, ['text'], at));
    expect(kinds.map((o) => [o.kind, o.version])).toEqual([
      ['initial', 1],
      ['changed', 2],
      ['changed', 3],
      ['changed', 4],
    ]);
  });

  it('keeps keys apart', async () => {
    const s = await StateStore.load(file);
    s.observe('a', { text: 'X' }, ['text'], at);
    expect(s.observe('b', { text: 'X' }, ['text'], at).kind).toBe('initial');
  });
});

describe('StateStore on disk', () => {
  it('saves and loads, so a restart remembers', async () => {
    const s = await StateStore.load(file);
    s.observe('k', { text: 'A' }, ['text'], at);
    s.observe('k', { text: 'B' }, ['text'], at);
    await s.save();
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    const again = await StateStore.load(file);
    expect(again.get('k')).toMatchObject({ version: 2, snapshot: { text: 'B' } });
    expect(again.observe('k', { text: 'B' }, ['text'], at).kind).toBe('same');
  });

  it('does not write when nothing changed', async () => {
    const s = await StateStore.load(file);
    await s.save();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps an unreadable file aside and starts fresh', async () => {
    fs.writeFileSync(file, '{ half a fi');
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = await StateStore.load(file);
    err.mockRestore();
    expect(s.get('k')).toBeUndefined();
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(dir).some((n) => n.startsWith('state.json.bad-'))).toBe(true);
  });
});
