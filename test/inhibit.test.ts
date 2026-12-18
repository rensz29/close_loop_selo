import { describe, expect, it } from 'vitest';
import { decideInhibit, startsWithPrefix, type Shown } from '../src/inhibit';

const REAL = 'Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization';
const shown = (text: string, key = 'recommendation@901', version = 1): Shown => ({ key, version, text });

describe('startsWithPrefix (SRW-FR-17)', () => {
  it('true for a text that starts with "Inhibit", in any case, after leading spaces', () => {
    expect(startsWithPrefix(REAL, 'Inhibit')).toBe(true);
    expect(startsWithPrefix('INHIBIT operator', 'Inhibit')).toBe(true);
    expect(startsWithPrefix('  inhibit the next batch', 'Inhibit')).toBe(true);
    expect(startsWithPrefix('Inhibit', ' inhibit ')).toBe(true);
  });

  it('false for anything else, including "Do not inhibit…" and an empty text', () => {
    expect(startsWithPrefix('Do not inhibit the next batch', 'Inhibit')).toBe(false);
    expect(startsWithPrefix('Release sampling and proceed', 'Inhibit')).toBe(false);
    expect(startsWithPrefix('Recommend to inhibit', 'Inhibit')).toBe(false);
    expect(startsWithPrefix('', 'Inhibit')).toBe(false);
    expect(startsWithPrefix('Inhibit operator', '')).toBe(false);
  });
});

describe('decideInhibit (SDLC §4.2, the value table)', () => {
  it('nothing decided yet: no value, so nothing is written', () => {
    expect(decideInhibit([], 'Inhibit', null)).toBeNull();
  });

  it('an "Inhibit" text: true, with the key, version and text that decided it', () => {
    expect(decideInhibit([shown(REAL, 'recommendation@578', 3)], 'Inhibit', null)).toEqual({
      value: true,
      reason: 'RECOMMENDATION',
      key: 'recommendation@578',
      version: 3,
      text: REAL,
    });
  });

  it('another text or an empty text: false', () => {
    expect(decideInhibit([shown('Release sampling and proceed')], 'Inhibit', null)).toMatchObject({ value: false, reason: 'RECOMMENDATION' });
    expect(decideInhibit([shown('')], 'Inhibit', null)).toMatchObject({ value: false });
  });

  it('several frames: true when any of them starts with it, and that one is named', () => {
    const d = decideInhibit([shown('Release batch', 'recommendation@1'), shown(REAL, 'recommendation@2')], 'Inhibit', null);
    expect(d).toMatchObject({ value: true, key: 'recommendation@2' });
    expect(decideInhibit([shown('A', 'k1'), shown('B', 'k2')], 'Inhibit', null)).toMatchObject({ value: false, key: 'k1' });
  });

  it('when the watcher can\'t see (stale, signed out, stopping): false, even with an "Inhibit" text, and even before any decision', () => {
    for (const reason of ['NO_LIVE_DATA', 'NO_RECOMMENDATION_FRAME', 'LOGIN_PAGE', 'SIGINT']) {
      expect(decideInhibit([shown(REAL)], 'Inhibit', reason)).toEqual({ value: false, reason });
    }
    expect(decideInhibit([], 'Inhibit', 'NO_LIVE_DATA')).toEqual({ value: false, reason: 'NO_LIVE_DATA' });
  });
});
