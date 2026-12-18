// Pure: find the recommendation on a screen and the text it shows (SDLC §4.2).
//
// Setup answer (getHMISubsystemMetaData):
//   data.hmiOperatingUnitGraphics[<screenId>][<groupId>] = { hmiWidgetList: [widgetId…],
//     [<widgetId>]: { operatingCharacteristics: { [<ocId>]: { deviceName, deviceDesc, … } } } }
// Live answer (getHmiParameterState):
//   data["<tag>_#<site>"][<widgetId>] = { "1": { label | fill, propertyList }, widgetPropertyId: <ocId>, … }
//
// The recommendation is the text of the other OCs in the group that holds the anchor label
// ("Recommendation:"), in widget order. A live label for one of those OCs replaces its setup text.

export interface Frame {
  /** "recommendation@<screenId>", or "recommendation@<screenId>#<n>" when a screen has more than one. */
  key: string;
  screenId: string;
  groupId: string;
  anchorOcId: string;
  /** The OCs whose text makes the recommendation, in widget order. */
  ocIds: string[];
  /** Each OC's setup text (deviceName, else deviceDesc). */
  setupText: Record<string, string>;
  /** Text after the anchor in the anchor's own OC ("Recommendation: Do X"), or "". */
  anchorRest: string;
}

export interface LiveLabel {
  label: string;
  tag: string;
}

export interface Recommendation {
  key: string;
  screenId: string;
  groupId: string;
  text: string;
  /** "live" when at least one part came from a live label. */
  source: 'setup' | 'live';
  ocIds: string[];
}

/** Collapses runs of white space and trims. */
export function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * If `name` starts with the anchor label (case, spaces and the trailing colon don't matter), returns what
 * follows it ("" for the bare label); otherwise null. "Recommendations:" does not match "Recommendation:".
 */
export function matchAnchor(name: string, anchorLabel: string): string | null {
  const word = normalizeText(anchorLabel).replace(/:$/, '').trim();
  if (!word) return null;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const m = new RegExp(`^\\s*${escaped}\\s*(?::|$|\\s)(.*)$`, 'is').exec(name);
  return m ? normalizeText(m[1] ?? '') : null;
}

/** Every "Recommendation:" frame in a setup answer, for the given screens (empty = all). */
export function findFrames(setupJson: unknown, anchorLabel: string, screens: string[] = []): Frame[] {
  const graphics = get(get(setupJson, 'data'), 'hmiOperatingUnitGraphics');
  if (!isObject(graphics)) return [];
  const frames: Frame[] = [];
  for (const [screenId, screen] of Object.entries(graphics)) {
    if (!isObject(screen)) continue; // e.g. "hmiOUList": [578]
    if (screens.length > 0 && !screens.includes(screenId)) continue;
    const inScreen: Omit<Frame, 'key'>[] = [];
    for (const [groupId, group] of Object.entries(screen)) {
      if (!isObject(group)) continue;
      const ocs = groupOcs(group);
      let anchor: { ocId: string; rest: string } | null = null;
      for (const oc of ocs) {
        const rest = matchAnchor(oc.name, anchorLabel);
        if (rest !== null) {
          anchor = { ocId: oc.ocId, rest };
          break;
        }
      }
      if (!anchor) continue;
      const others = ocs.filter((oc) => oc.ocId !== anchor.ocId);
      inScreen.push({
        screenId,
        groupId,
        anchorOcId: anchor.ocId,
        anchorRest: anchor.rest,
        ocIds: others.map((oc) => oc.ocId),
        setupText: Object.fromEntries(others.map((oc) => [oc.ocId, normalizeText(oc.name)])),
      });
    }
    inScreen.forEach((f, i) =>
      frames.push({ ...f, key: inScreen.length === 1 ? `recommendation@${screenId}` : `recommendation@${screenId}#${i + 1}` }),
    );
  }
  return frames;
}

/** OC id → live label, from a live answer. A label from the OC's own `EXPRESSION_<ocId>` tag wins over others. */
export function liveLabels(liveJson: unknown): Map<string, LiveLabel> {
  const out = new Map<string, LiveLabel>();
  const data = get(liveJson, 'data');
  if (!isObject(data)) return out;
  for (const [tagKey, perWidget] of Object.entries(data)) {
    if (!isObject(perWidget)) continue;
    const tag = tagKey.replace(/_#[^#]*$/, '');
    for (const entry of Object.values(perWidget)) {
      if (!isObject(entry) || entry.widgetPropertyId === undefined || entry.widgetPropertyId === null) continue;
      const ocId = String(entry.widgetPropertyId);
      for (const state of Object.values(entry)) {
        if (!isObject(state) || typeof state.label !== 'string') continue;
        const own = tag === `EXPRESSION_${ocId}`;
        if (own || !out.has(ocId)) out.set(ocId, { label: state.label, tag });
      }
    }
  }
  return out;
}

/** The text each frame shows: live labels where there are any, setup text elsewhere. */
export function currentRecommendations(frames: Frame[], labels: Map<string, LiveLabel> | null): Recommendation[] {
  return frames.map((f) => {
    let live = false;
    const parts = [f.anchorRest];
    for (const ocId of f.ocIds) {
      const l = labels?.get(ocId);
      if (l) live = true;
      parts.push(l ? normalizeText(l.label) : (f.setupText[ocId] ?? ''));
    }
    return {
      key: f.key,
      screenId: f.screenId,
      groupId: f.groupId,
      text: normalizeText(parts.filter(Boolean).join(' ')),
      source: live ? 'live' : 'setup',
      ocIds: f.ocIds,
    };
  });
}

/** The OCs of a group, in hmiWidgetList order (widgets not in the list follow, in key order). */
function groupOcs(group: Record<string, unknown>): { ocId: string; name: string }[] {
  const listed = Array.isArray(group.hmiWidgetList) ? group.hmiWidgetList.map(String) : [];
  const widgetIds = [...listed, ...Object.keys(group).filter((k) => !listed.includes(k))];
  const out: { ocId: string; name: string }[] = [];
  for (const wid of widgetIds) {
    const ocs = get(group[wid], 'operatingCharacteristics');
    if (!isObject(ocs)) continue;
    for (const [ocId, oc] of Object.entries(ocs)) {
      if (!isObject(oc)) continue;
      const name = typeof oc.deviceName === 'string' && oc.deviceName.trim() ? oc.deviceName : typeof oc.deviceDesc === 'string' ? oc.deviceDesc : '';
      out.push({ ocId, name });
    }
  }
  return out;
}

function get(o: unknown, key: string): unknown {
  return isObject(o) ? o[key] : undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
