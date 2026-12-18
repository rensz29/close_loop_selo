import { describe, expect, it } from 'vitest';
import { isLoginUrl, parseGetData, safeUrl } from '../src/getdata';
import { displayOverride } from '../src/display';

const BASE = 'https://cerebra.example/web/api/getData';

describe('parseGetData', () => {
  it('reads the inner endpoint, unencoded or encoded', () => {
    expect(parseGetData(`${BASE}?url=/assetMonitoring/getHmiParameters`)).toEqual({
      endpoint: '/assetMonitoring/getHmiParameters',
      innerUrl: '/assetMonitoring/getHmiParameters',
    });
    expect(parseGetData(`${BASE}?url=%2FassetMonitoring%2FgetHmiParameters%3FassetId%3D7%26view%3D3`)).toEqual({
      endpoint: '/assetMonitoring/getHmiParameters',
      innerUrl: '/assetMonitoring/getHmiParameters?assetId=7&view=3',
    });
  });

  it('ignores everything that is not getData with a url value', () => {
    expect(parseGetData('https://cerebra.example/socket.io/?EIO=3&transport=polling')).toBeNull();
    expect(parseGetData('https://cerebra.example/static/1965.aed5b21c0807d5c9.js')).toBeNull();
    expect(parseGetData(`${BASE}`)).toBeNull();
    expect(parseGetData(`${BASE}?url=assetMonitoring/x`)).toBeNull();
    expect(parseGetData(`${BASE}Extra?url=/assetMonitoring/x`)).toBeNull();
    expect(parseGetData('not a url')).toBeNull();
  });
});

describe('isLoginUrl', () => {
  it("knows Microsoft's sign-in pages", () => {
    expect(isLoginUrl('https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize?client_id=x')).toBe(true);
    expect(isLoginUrl('https://LOGIN.MICROSOFTONLINE.COM/common')).toBe(true);
    expect(isLoginUrl('https://login.live.com/')).toBe(true);
    expect(isLoginUrl('https://cerebra.example/selo3')).toBe(false);
    expect(isLoginUrl('https://cerebra.example/login.microsoftonline.com')).toBe(false);
    expect(isLoginUrl('about:blank')).toBe(false);
  });
});

describe('safeUrl', () => {
  it('drops the query string and fragment, which can hold sign-in codes', () => {
    expect(safeUrl('https://cerebra.example/app/view?code=abc#id_token=xyz')).toBe('https://cerebra.example/app/view');
    expect(safeUrl('nope')).toBe('(not a URL)');
  });
});

describe('displayOverride', () => {
  it('points the visible browser at WSLg when DISPLAY is a remote VcXsrv address', () => {
    expect(displayOverride({ DISPLAY: '8.8.8.8:0.0' }, true)).toBe(':0');
    expect(displayOverride({}, true)).toBe(':0');
  });
  it('keeps a local DISPLAY, and does nothing without WSLg', () => {
    expect(displayOverride({ DISPLAY: ':0' }, true)).toBeUndefined();
    expect(displayOverride({ DISPLAY: ':1.0' }, true)).toBeUndefined();
    expect(displayOverride({ DISPLAY: '8.8.8.8:0.0' }, false)).toBeUndefined();
  });
});
