import { describe, expect, it } from 'vitest';
import { Staleness } from '../src/staleness';

const S = 1000;
const AFTER = 120 * S;

describe('Staleness (SRW-FR-12)', () => {
  it('nothing while live answers keep coming', () => {
    const st = new Staleness(AFTER, 0);
    for (let now = 5 * S; now < 600 * S; now += 5 * S) {
      expect(st.tick(now, true, now - 3 * S)).toEqual({ action: 'none' });
    }
  });

  it('reload, then data_stale once, then reloads without more events, then resumed', () => {
    const st = new Staleness(AFTER, 0);
    const lastLive = 10 * S;
    expect(st.tick(100 * S, true, lastLive)).toEqual({ action: 'none' }); // still inside 120 s
    expect(st.tick(131 * S, true, lastLive)).toEqual({ action: 'reload' }); // 120 s since start, not fresh
    expect(st.tick(200 * S, true, lastLive)).toEqual({ action: 'none' });
    expect(st.tick(251 * S, true, lastLive)).toEqual({ action: 'reload', stale: 'NO_LIVE_DATA' });
    expect(st.isStale).toBe(true);
    expect(st.tick(371 * S, true, lastLive)).toEqual({ action: 'reload' });
    expect(st.tick(375 * S, true, 374 * S)).toEqual({ action: 'resumed' });
    expect(st.isStale).toBe(false);
    expect(st.tick(380 * S, true, 378 * S)).toEqual({ action: 'none' });
  });

  it('a reload that fixes it sends no event', () => {
    const st = new Staleness(AFTER, 0);
    expect(st.tick(121 * S, true, null)).toEqual({ action: 'reload' });
    expect(st.tick(130 * S, true, 129 * S)).toEqual({ action: 'none' });
    expect(st.isStale).toBe(false);
  });

  it('names the reason: no frame (wrong address) or no live data', () => {
    const noFrame = new Staleness(AFTER, 0);
    noFrame.tick(121 * S, false, 120 * S);
    expect(noFrame.tick(242 * S, false, 241 * S)).toEqual({ action: 'reload', stale: 'NO_RECOMMENDATION_FRAME' });
  });
});
