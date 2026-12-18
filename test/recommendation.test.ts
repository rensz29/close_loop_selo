import { describe, expect, it } from 'vitest';
import { currentRecommendations, findFrames, liveLabels, matchAnchor, normalizeText } from '../src/recommendation';
import { liveAnswer, RECOMMENDATION, setupAnswer } from './fixtures';

describe('matchAnchor', () => {
  it('matches the label whatever the case, spaces and colon', () => {
    expect(matchAnchor('Recommendation:', 'Recommendation:')).toBe('');
    expect(matchAnchor('  recommendation  ', 'Recommendation:')).toBe('');
    expect(matchAnchor('RECOMMENDATION :', 'Recommendation:')).toBe('');
    expect(matchAnchor('Recommendation: Release sampling and proceed', 'Recommendation:')).toBe('Release sampling and proceed');
  });
  it('does not match other words that start the same', () => {
    expect(matchAnchor('Recommendations:', 'Recommendation:')).toBeNull();
    expect(matchAnchor('Recommended mass flow', 'Recommendation:')).toBeNull();
    expect(matchAnchor('Alarm icon', 'Recommendation:')).toBeNull();
  });
  it('works for a label of several words', () => {
    expect(matchAnchor('Next  action: open valve', 'Next action:')).toBe('open valve');
  });
});

describe('findFrames', () => {
  it('finds the frame by its label and takes the other text in it', () => {
    const frames = findFrames(setupAnswer(), 'Recommendation:');
    expect(frames).toEqual([
      {
        key: 'recommendation@901',
        screenId: '901',
        groupId: '5001',
        anchorOcId: '7001',
        anchorRest: '',
        ocIds: ['7002'],
        setupText: { '7002': RECOMMENDATION },
      },
    ]);
  });

  it('ignores screens not asked for, answers without the frame, and broken shapes', () => {
    expect(findFrames(setupAnswer(), 'Recommendation:', ['578'])).toEqual([]);
    expect(findFrames(setupAnswer({ anchor: 'Status:' }), 'Recommendation:')).toEqual([]);
    expect(findFrames({ data: { hmiOperatingUnitGraphics: [] } }, 'Recommendation:')).toEqual([]);
    expect(findFrames(null, 'Recommendation:')).toEqual([]);
  });

  it('numbers the frames when a screen has more than one', () => {
    const a = setupAnswer();
    const screen = a.data.hmiOperatingUnitGraphics['901'] as Record<string, unknown>;
    screen['5009'] = {
      hmiWidgetList: [6091, 6092],
      '6091': { operatingCharacteristics: { '7091': { deviceName: 'Recommendation:' } } },
      '6092': { operatingCharacteristics: { '7092': { deviceName: 'Second one' } } },
    };
    expect(findFrames(a, 'Recommendation:').map((f) => f.key)).toEqual(['recommendation@901#1', 'recommendation@901#2']);
  });

  it('uses deviceDesc when deviceName is empty', () => {
    const a = setupAnswer();
    const w = (a.data.hmiOperatingUnitGraphics['901'] as any)['5001']['6002'].operatingCharacteristics['7002'];
    w.deviceName = '';
    w.deviceDesc = 'From the description';
    expect(findFrames(a, 'Recommendation:')[0]!.setupText['7002']).toBe('From the description');
  });
});

describe('liveLabels', () => {
  it('reads labels by OC id and ignores colours', () => {
    const labels = liveLabels(liveAnswer({ '7002': { tag: 'SOME_TAG', label: 'Go for the lab testing' } }));
    expect([...labels.entries()]).toEqual([['7002', { label: 'Go for the lab testing', tag: 'SOME_TAG' }]]);
  });

  it("prefers the OC's own EXPRESSION_<ocId> label over a raw tag's", () => {
    const live = liveAnswer();
    live.data['RAW_STATUS_#SITE'] = { '6002': { '1': { label: 'None', propertyList: ['label'] }, widgetPropertyId: 7002 } };
    live.data['EXPRESSION_7002_#SITE'] = { '6002': { '1': { label: 'CIP Final Rinse', propertyList: ['label'] }, widgetPropertyId: 7002 } };
    expect(liveLabels(live).get('7002')).toEqual({ label: 'CIP Final Rinse', tag: 'EXPRESSION_7002' });
    // and the same whichever comes first
    const reversed = { data: Object.fromEntries(Object.entries(live.data).reverse()) };
    expect(liveLabels(reversed).get('7002')?.label).toBe('CIP Final Rinse');
  });

  it('copes with broken answers', () => {
    expect(liveLabels(null).size).toBe(0);
    expect(liveLabels({ data: { X: [1, 2], Y: { w: { widgetPropertyId: null } } } }).size).toBe(0);
  });
});

describe('currentRecommendations', () => {
  const frames = findFrames(setupAnswer(), 'Recommendation:');

  it('shows the setup text when there is no live label', () => {
    expect(currentRecommendations(frames, null)).toEqual([
      { key: 'recommendation@901', screenId: '901', groupId: '5001', text: RECOMMENDATION, source: 'setup', ocIds: ['7002'] },
    ]);
  });

  it('shows a live label in place of the setup text', () => {
    const labels = liveLabels(liveAnswer({ '7002': { tag: 'EXPRESSION_7002', label: '  Release   sampling and proceed ' } }));
    expect(currentRecommendations(frames, labels)[0]).toMatchObject({ text: 'Release sampling and proceed', source: 'live' });
  });

  it('keeps text written after the label in the same OC', () => {
    const own = findFrames(setupAnswer({ anchor: 'Recommendation: Check the pump.' }), 'Recommendation:');
    expect(currentRecommendations(own, null)[0]!.text).toBe(`Check the pump. ${RECOMMENDATION}`);
  });
});

describe('normalizeText', () => {
  it('collapses white space', () => {
    expect(normalizeText('  a \n\t b  ')).toBe('a b');
  });
});
