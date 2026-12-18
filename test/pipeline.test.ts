import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WATCH } from '../src/config';
import { recommendationEventId, type WatchEvent } from '../src/events';
import { Pipeline, sameEndpoint } from '../src/pipeline';
import { replay } from '../src/replay';
import { JsonlSink } from '../src/sinks/jsonl';
import { StateStore } from '../src/state';
import { LIVE_ENDPOINT, liveAnswer, RECOMMENDATION, SETUP_ENDPOINT, setupAnswer } from './fixtures';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srw-pipeline-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const quiet = () => undefined;
async function newPipeline(opts: { emitInitial?: boolean } = {}) {
  const store = await StateStore.load(path.join(dir, 'state.json'));
  const sink = new JsonlSink(path.join(dir, 'events.jsonl'), quiet);
  return new Pipeline({ watch: DEFAULT_WATCH, watcher: 'test', emitInitial: opts.emitInitial ?? true }, store, sink);
}
const logged = (): WatchEvent[] =>
  fs.existsSync(path.join(dir, 'events.jsonl'))
    ? fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as WatchEvent)
    : [];
const t = (s: number) => new Date(Date.UTC(2026, 11, 18, 6, 0, s));
/** Page load: the setup answer, then the first live answer, which decides what the screen shows. */
async function load(p: Pipeline, s: number, text?: string) {
  await p.handle(SETUP_ENDPOINT, setupAnswer(text ? { text } : {}), t(s));
  return p.handle(LIVE_ENDPOINT, liveAnswer(), t(s + 5));
}

describe('Pipeline', () => {
  it('first sight with the first live answer after the setup answer, then nothing while the text stays', async () => {
    const p = await newPipeline();
    expect(await p.handle(SETUP_ENDPOINT, setupAnswer(), t(0))).toEqual([]);
    const first = await p.handle(LIVE_ENDPOINT, liveAnswer(), t(5));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      type: 'recommendation_initial',
      key: 'recommendation@901',
      version: 1,
      screenId: '901',
      text: RECOMMENDATION,
      endpoint: LIVE_ENDPOINT,
      eventId: recommendationEventId('recommendation@901', 1),
      current: { source: 'setup', ocIds: ['7002'], groupId: '5001' },
    });
    expect(await p.handle(LIVE_ENDPOINT, liveAnswer(), t(10))).toEqual([]);
    expect(await p.handle(SETUP_ENDPOINT, setupAnswer(), t(600))).toEqual([]);
    expect(logged().map((e) => e.type)).toEqual(['recommendation_initial']);
  });

  it('a new setup text after a reload is a change', async () => {
    const p = await newPipeline();
    await load(p, 0);
    const [ev] = await p.handle(SETUP_ENDPOINT, setupAnswer({ text: 'Release sampling and proceed' }), t(600));
    expect(ev).toMatchObject({
      type: 'recommendation_changed',
      version: 2,
      text: 'Release sampling and proceed',
      changes: { text: { old: RECOMMENDATION, new: 'Release sampling and proceed' } },
      previous: { text: RECOMMENDATION },
    });
  });

  it('a live label on the recommendation is a change, and its end is a change back', async () => {
    const p = await newPipeline();
    await load(p, 0);
    const live = liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: 'Go for the lab testing' } });
    const [on] = await p.handle(LIVE_ENDPOINT, live, t(10));
    expect(on).toMatchObject({ type: 'recommendation_changed', version: 2, text: 'Go for the lab testing', endpoint: LIVE_ENDPOINT, current: { source: 'live' } });
    expect(await p.handle(LIVE_ENDPOINT, live, t(15))).toEqual([]);
    const [off] = await p.handle(LIVE_ENDPOINT, liveAnswer(), t(20));
    expect(off).toMatchObject({ type: 'recommendation_changed', version: 3, text: RECOMMENDATION, current: { source: 'setup' } });
  });

  it('watches nothing else: an alarm badge turning on is not an event', async () => {
    const p = await newPipeline();
    await load(p, 0);
    const badgeOn = liveAnswer();
    badgeOn.data['OTHER_#SITE'] = { '6003': { '1': { label: 'ALARM', propertyList: ['label'] }, widgetPropertyId: 7003 } };
    expect(await p.handle(LIVE_ENDPOINT, badgeOn, t(10))).toEqual([]);
    expect(await p.handle('/assetMonitoring/getHmiParameterRecentData/', { data: {} }, t(11))).toEqual([]);
  });

  it('a live answer before any setup answer does nothing', async () => {
    const p = await newPipeline();
    expect(await p.handle(LIVE_ENDPOINT, liveAnswer(), t(0))).toEqual([]);
    expect(p.knowsFrames).toBe(false);
    expect(p.lastLiveAt).toBe(t(0).getTime());
  });

  it('a setup answer for another screen leaves the known frame alone', async () => {
    const p = await newPipeline();
    await p.handle(SETUP_ENDPOINT, setupAnswer(), t(0));
    await p.handle(SETUP_ENDPOINT, setupAnswer({ screen: '902', anchor: 'Status:' }), t(1));
    expect(p.knowsFrames).toBe(true);
    const [ev] = await p.handle(LIVE_ENDPOINT, liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: 'X' } }), t(5));
    expect(ev).toMatchObject({ type: 'recommendation_initial', key: 'recommendation@901', text: 'X' });
  });

  it('EMIT_INITIAL=false keeps the first sight without an event, and still reports changes', async () => {
    const p = await newPipeline({ emitInitial: false });
    expect(await load(p, 0)).toEqual([]);
    expect((await p.handle(SETUP_ENDPOINT, setupAnswer({ text: 'New' }), t(9)))[0]).toMatchObject({ type: 'recommendation_changed', version: 2 });
  });

  it('after a restart: no repeat, and a change made while down is sent once', async () => {
    const p1 = await newPipeline();
    await load(p1, 0);
    const p2 = await newPipeline();
    expect(await load(p2, 100)).toEqual([]);
    const p3 = await newPipeline();
    const changed = await load(p3, 200, 'Changed while down');
    expect(changed.map((e) => [e.type, e.version])).toEqual([['recommendation_changed', 2]]);
  });

  it('after a restart while a live label is shown: no false change back to the setup text', async () => {
    const live = liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: 'Go for the lab testing' } });
    const p1 = await newPipeline();
    await p1.handle(SETUP_ENDPOINT, setupAnswer(), t(0));
    await p1.handle(LIVE_ENDPOINT, live, t(5));
    const p2 = await newPipeline();
    expect(await p2.handle(SETUP_ENDPOINT, setupAnswer(), t(100))).toEqual([]);
    expect(await p2.handle(LIVE_ENDPOINT, live, t(105))).toEqual([]);
    expect(logged().map((e) => e.text)).toEqual(['Go for the lab testing']);
  });

  it('killed after the log but before the state: the repeat has the same eventId', async () => {
    const p1 = await newPipeline();
    await load(p1, 0);
    const saved = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    const [first] = await p1.handle(SETUP_ENDPOINT, setupAnswer({ text: 'B' }), t(10));
    fs.writeFileSync(path.join(dir, 'state.json'), saved); // as if the state save never happened
    const p2 = await newPipeline();
    const [again] = await load(p2, 20, 'B');
    expect(again!.eventId).toBe(first!.eventId);
    expect(logged().filter((e) => e.type === 'recommendation_changed').map((e) => e.eventId)).toEqual([first!.eventId, first!.eventId]);
  });

  it('keeps the order of answers given at the same time, and of other events', async () => {
    const p = await newPipeline();
    await p.handle(LIVE_ENDPOINT, liveAnswer(), t(0));
    await Promise.all([
      p.handle(SETUP_ENDPOINT, setupAnswer(), t(0)),
      p.emit([{ eventId: 'x', type: 'watcher_started', ts: t(0).toISOString(), watcher: 'test' }]),
      p.handle(SETUP_ENDPOINT, setupAnswer({ text: 'B' }), t(1)),
    ]);
    expect(logged().map((e) => e.type)).toEqual(['recommendation_initial', 'watcher_started', 'recommendation_changed']);
  });
});

describe('sameEndpoint', () => {
  it('ignores a trailing slash and case', () => {
    expect(sameEndpoint('/assetMonitoring/getHmiParameterState/', '/assetMonitoring/getHmiParameterState')).toBe(true);
    expect(sameEndpoint('/assetMonitoring/gethmiparameterstate', '/assetMonitoring/getHmiParameterState/')).toBe(true);
    expect(sameEndpoint('/assetMonitoring/getHmiParameterRecentData/', '/assetMonitoring/getHmiParameterState/')).toBe(false);
  });
});

describe('replay', () => {
  it('runs a discover folder through the same steps, the same way every time', async () => {
    const folder = path.join(dir, 'raw');
    fs.mkdirSync(folder);
    const answers: [string, unknown][] = [
      [SETUP_ENDPOINT, setupAnswer()],
      [LIVE_ENDPOINT, liveAnswer()],
      ['/assetMonitoring/getHmiParameterRecentData/', { data: {} }],
      [LIVE_ENDPOINT, liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: 'Go for the lab testing' } })],
    ];
    const index = answers.map(([endpoint, body], i) => {
      const file = `f${i}.json`;
      fs.writeFileSync(path.join(folder, file), JSON.stringify(body));
      return JSON.stringify({ seq: i + 1, ts: t(i * 5).toISOString(), endpoint, innerUrl: `${endpoint}?format=json`, method: 'GET', status: 200, file, json: true });
    });
    // one failed answer, which replay skips
    index.push(JSON.stringify({ seq: 9, ts: t(50).toISOString(), endpoint: LIVE_ENDPOINT, innerUrl: LIVE_ENDPOINT, method: 'GET', status: 500 }));
    fs.writeFileSync(path.join(folder, 'index.jsonl'), `${index.reverse().join('\n')}\n`);

    const out = path.join(dir, 'out');
    const watchFile = path.join(dir, 'watch.json');
    fs.writeFileSync(watchFile, JSON.stringify(DEFAULT_WATCH));
    const r = await replay(folder, out, { watchFile, quiet: true });
    expect(r.answers).toEqual({ setup: 1, live: 2 });
    expect(r.events.map((e) => e.type)).toEqual(['recommendation_initial', 'recommendation_changed']);
    expect(r.finalText).toEqual({ 'recommendation@901': 'Go for the lab testing' });
    // a fresh folder gives the same events, with the same ids
    const again = await replay(folder, path.join(dir, 'out2'), { watchFile, quiet: true });
    expect(again.events.map((e) => [e.type, e.eventId])).toEqual(r.events.map((e) => [e.type, e.eventId]));
  });
});

describe('Pipeline, stage 3: what is shown now, and each page load starts fresh (SRW-FR-20)', () => {
  it('shownNow is empty until the first decision, then holds the text, key and version', async () => {
    const p = await newPipeline();
    expect(p.shownNow).toEqual([]);
    await p.handle(SETUP_ENDPOINT, setupAnswer(), t(0));
    expect(p.shownNow).toEqual([]); // no live answer yet: nothing decided
    await p.handle(LIVE_ENDPOINT, liveAnswer(), t(5));
    expect(p.shownNow).toEqual([{ key: 'recommendation@901', version: 1, text: RECOMMENDATION }]);
    await p.handle(LIVE_ENDPOINT, liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: 'Release batch' } }), t(10));
    expect(p.shownNow).toEqual([{ key: 'recommendation@901', version: 2, text: 'Release batch' }]);
  });

  it('after resetPage, the old frame is forgotten: live answers alone decide nothing', async () => {
    const p = await newPipeline();
    await load(p, 0);
    expect(p.knowsFrames).toBe(true);
    await p.resetPage();
    expect(p.knowsFrames).toBe(false);
    expect(await p.handle(LIVE_ENDPOINT, liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: 'Release batch' } }), t(600))).toEqual([]);
    // what was shown is kept until the new page load decides (a reload alone doesn't change Write_inhibit)
    expect(p.shownNow.map((s) => s.text)).toEqual([RECOMMENDATION]);
  });

  it('after resetPage, the setup answer waits for the next live answer, as at a start', async () => {
    const p = await newPipeline();
    await load(p, 0);
    await p.resetPage();
    expect(await p.handle(SETUP_ENDPOINT, setupAnswer({ text: 'Release batch' }), t(600))).toEqual([]);
    const [ev] = await p.handle(LIVE_ENDPOINT, liveAnswer(), t(605));
    expect(ev).toMatchObject({ type: 'recommendation_changed', version: 2, text: 'Release batch' });
    expect(p.shownNow).toEqual([{ key: 'recommendation@901', version: 2, text: 'Release batch' }]);
  });

  it('a reload that lands on another screen with its own frame: only the new frame is shown', async () => {
    const p = await newPipeline();
    await load(p, 0);
    await p.resetPage();
    await p.handle(SETUP_ENDPOINT, setupAnswer({ screen: '777', text: 'Check the pump' }), t(600));
    await p.handle(LIVE_ENDPOINT, liveAnswer(), t(605));
    expect(p.shownNow.map((s) => s.key)).toEqual(['recommendation@777']);
  });

  it('a reload that lands on a screen without the frame: nothing known, the old text kept until the stale rule', async () => {
    const p = await newPipeline();
    await load(p, 0);
    await p.resetPage();
    const other = setupAnswer({ screen: '900' });
    delete (other.data.hmiOperatingUnitGraphics['900'] as Record<string, unknown>)['5001'];
    await p.handle(SETUP_ENDPOINT, other, t(600));
    await p.handle(LIVE_ENDPOINT, liveAnswer(), t(605));
    expect(p.knowsFrames).toBe(false);
    expect(p.silentSinceReload).toBe(false); // answers come: it's the wrong screen, not a silent Cerebra
    expect(p.shownNow.map((s) => s.text)).toEqual([RECOMMENDATION]);
  });

  it('silentSinceReload: the frame was seen, and no answer came since the reset', async () => {
    const p = await newPipeline();
    expect(p.silentSinceReload).toBe(false); // never seen a frame: that's "wrong screen", not "silent"
    await load(p, 0);
    expect(p.silentSinceReload).toBe(false);
    await p.resetPage();
    expect(p.silentSinceReload).toBe(true);
    await p.handle(LIVE_ENDPOINT, liveAnswer(), t(600));
    expect(p.silentSinceReload).toBe(false);
  });
});
