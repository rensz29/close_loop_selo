// Answers shaped like the real ones (SDLC §4.2), with made-up ids and text.

export const SETUP_ENDPOINT = '/assetMonitoring/getHMISubsystemMetaData/';
export const LIVE_ENDPOINT = '/assetMonitoring/getHmiParameterState/';
export const RECOMMENDATION = 'Inhibit operator from starting next starch mixing batch to avoid excess production';

const oc = (deviceName: string | null, extra: Record<string, unknown> = {}) => ({
  unit: null,
  deviceName,
  deviceDesc: deviceName,
  property_type: 'text',
  ouocTagId: null,
  recommendationFlag: 0,
  recommendationMessage: null,
  ...extra,
});

/** A setup answer: screen 900 without the frame, screen 901 with it, and an alarm badge that is not watched. */
export function setupAnswer(opts: { text?: string; screen?: string; anchor?: string; textOcId?: string } = {}) {
  const screen = opts.screen ?? '901';
  return {
    processingTime: 0.4,
    timestamp: 1797576832,
    status: 'success',
    message: '',
    data: {
      hmiOperatingUnitGraphics: {
        [screen]: {
          '5001': {
            // widgets listed text first, label second: the list decides the order, not the keys
            hmiWidgetList: [6001, 6002],
            '6002': { widgetName: 'singleLineText', staticFlag: 1, operatingCharacteristics: { '7002': oc(opts.text ?? RECOMMENDATION) } },
            '6001': { widgetName: 'singleLineText', staticFlag: 1, operatingCharacteristics: { '7001': oc(opts.anchor ?? 'Recommendation:') } },
            hmiWidgetGroupName: 'Frame 1',
            groupProperties: {},
          },
          '5002': {
            hmiWidgetList: [6003],
            '6003': {
              widgetName: 'badge',
              operatingCharacteristics: {
                '7003': oc('Alarm icon', { ouocTagId: 'HIGH_FLOW_FLAG_1', recommendationFlag: 1, recommendationMessage: 'Prognosis: …' }),
                '7004': ['not', 'an', 'object'],
              },
            },
          },
        },
        hmiOUList: [Number(screen)],
      },
    },
  };
}

/** A live answer: labels and colours by tag, each pointing at an OC through widgetPropertyId. */
export function liveAnswer(labels: Record<string, { tag: string; label: string }> = {}) {
  const data: Record<string, unknown> = {
    'HIGH_FLOW_FLAG_1_#SITE': { '6003': { '1': { fill: '#eb5757', propertyList: ['fill'] }, ouocTagId: 'HIGH_FLOW_FLAG_1', oussid: 'SITE', widgetPropertyId: 7003 } },
  };
  for (const [ocId, { tag, label }] of Object.entries(labels)) {
    data[`${tag}_#SITE`] = { '6002': { '1': { label, propertyList: ['label'] }, ouocTagId: tag, oussid: 'SITE', widgetPropertyId: Number(ocId) } };
  }
  return { processingTime: 0.1, status: 'success', data };
}
