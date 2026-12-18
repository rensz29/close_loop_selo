import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_WATCH, loadConfig, parseWatch } from '../src/config';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srw-config-'));
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(path.join(dir, 'config/watch.json'), JSON.stringify(DEFAULT_WATCH));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const load = (env: Record<string, string>, mode?: 'discover' | 'log' | 'write') =>
  loadConfig(env, { cwd: dir, ...(mode ? { mode } : {}) });

const problemsOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  throw new Error('expected a ConfigError');
};

describe('loadConfig', () => {
  it('uses the defaults of SDLC §4.5', () => {
    const cfg = load({ CEREBRA_URL: 'https://cerebra.example/selo3' });
    expect(cfg).toMatchObject({
      mode: 'log',
      headless: true,
      browserChannel: 'chromium',
      profileDir: path.join(dir, '.auth/profile'),
      dataDir: path.join(dir, 'data'),
      staleAfterSec: 120,
      setupReloadMin: 10,
      emitInitial: true,
      saveRaw: false,
      rawKeepDays: 7,
      writeUrl: null,
      writeToken: null,
      writeTimeoutMs: 5000,
    });
    expect(cfg.watcherName).toBe(os.hostname());
    expect(cfg.watch).toEqual(DEFAULT_WATCH);
  });

  it('needs CEREBRA_URL, as https (http only for this machine)', () => {
    expect(problemsOf(() => load({}))).toContain('CEREBRA_URL is required (the SELO-3 Process View address)');
    expect(problemsOf(() => load({ CEREBRA_URL: 'http://cerebra.example/x' }))).toContain('CEREBRA_URL must be an https:// address');
    expect(problemsOf(() => load({ CEREBRA_URL: 'not a url' }))).toContain('CEREBRA_URL must be an https:// address');
    expect(load({ CEREBRA_URL: 'http://localhost:8799/' }).cerebraUrl).toBe('http://localhost:8799/');
  });

  it('lets the --mode argument win over SRW_MODE', () => {
    expect(load({ CEREBRA_URL: 'https://c.example', SRW_MODE: 'log' }, 'discover').mode).toBe('discover');
  });

  it('refuses an unknown mode', () => {
    expect(problemsOf(() => load({ CEREBRA_URL: 'https://c.example', SRW_MODE: 'armed' }))[0]).toMatch(/^SRW_MODE must be one of/);
  });

  it('needs WRITE_URL and WRITE_TOKEN in write mode (SDLC §4.5)', () => {
    const base = { CEREBRA_URL: 'https://c.example', SRW_MODE: 'write' };
    expect(problemsOf(() => load(base))).toEqual(
      expect.arrayContaining(['WRITE_URL is required when SRW_MODE=write', 'WRITE_TOKEN is required when SRW_MODE=write']),
    );
    expect(problemsOf(() => load({ ...base, WRITE_URL: 'http://10.0.0.10:8080/x' }))).toEqual(['WRITE_TOKEN is required when SRW_MODE=write']);
    const cfg = load({ ...base, WRITE_URL: 'http://10.0.0.10:8080/x', WRITE_TOKEN: 'tok', WRITE_TIMEOUT_MS: '2000' });
    expect(cfg).toMatchObject({ mode: 'write', writeUrl: 'http://10.0.0.10:8080/x', writeToken: 'tok', writeTimeoutMs: 2000 });
  });

  it('allows plain http for WRITE_URL only to localhost or a private address (SRW-E16)', () => {
    const base = { CEREBRA_URL: 'https://c.example', SRW_MODE: 'write', WRITE_TOKEN: 'tok' };
    const refused = 'WRITE_URL must be https://, or http:// to localhost or a private address (10.x, 172.16-31.x, 192.168.x)';
    for (const url of ['http://gateway.example/x', 'http://8.8.8.8:8080/x', 'http://11.0.0.1/x', 'http://172.15.0.1/x', 'http://172.32.0.1/x', 'http://192.169.0.1/x', 'http://10.0.0.300/x', 'ftp://10.0.0.1/x', 'not a url']) {
      expect(problemsOf(() => load({ ...base, WRITE_URL: url })), url).toEqual([refused]);
    }
    for (const url of ['http://10.1.2.3:8080/data/v1/x', 'http://172.16.0.1/x', 'http://172.31.255.255/x', 'http://192.168.1.10/x', 'http://localhost:8797/x', 'http://127.0.0.1:8797/x', 'https://gateway.example/x']) {
      expect(load({ ...base, WRITE_URL: url }).writeUrl, url).toBe(url);
    }
    // CEREBRA_URL stays https (or this machine): the private-address rule is for the gateway only.
    expect(problemsOf(() => load({ CEREBRA_URL: 'http://10.1.2.3/cerebra' }))).toContain('CEREBRA_URL must be an https:// address');
  });

  it('refuses the old webhook mode', () => {
    expect(problemsOf(() => load({ CEREBRA_URL: 'https://c.example', SRW_MODE: 'webhook' }))[0]).toBe('SRW_MODE must be one of discover, log, write');
  });

  it('checks numbers and true/false settings; SETUP_RELOAD_MIN=0 turns the reload off', () => {
    const problems = problemsOf(() =>
      load({ CEREBRA_URL: 'https://c.example', STALE_AFTER_SEC: '5', RAW_KEEP_DAYS: 'x', HEADLESS: 'maybe', SETUP_RELOAD_MIN: '-1' }),
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        'STALE_AFTER_SEC must be a whole number, at least 10',
        'RAW_KEEP_DAYS must be a whole number, at least 1',
        'HEADLESS must be true or false',
        'SETUP_RELOAD_MIN must be a whole number, at least 0',
      ]),
    );
    expect(load({ CEREBRA_URL: 'https://c.example', HEADLESS: 'FALSE', SETUP_RELOAD_MIN: '0' })).toMatchObject({ headless: false, setupReloadMin: 0 });
  });

  it('lists every problem at once and never prints the token', () => {
    const e = (() => {
      try {
        load({ SRW_MODE: 'write', WRITE_URL: 'ftp://x', WRITE_TOKEN: 'secret-token-123' });
      } catch (err) {
        return err as ConfigError;
      }
      throw new Error('expected a ConfigError');
    })();
    expect(e.problems.length).toBeGreaterThanOrEqual(2);
    expect(e.message).not.toContain('secret-token-123');
  });

  it('reports a missing or broken watch.json', () => {
    fs.writeFileSync(path.join(dir, 'config/watch.json'), '{ not json');
    expect(problemsOf(() => load({ CEREBRA_URL: 'https://c.example' }))[0]).toMatch(/^config\/watch\.json can't be read as JSON/);
  });
});

describe('parseWatch', () => {
  it('accepts the committed watch.json', () => {
    const committed = JSON.parse(fs.readFileSync(new URL('../config/watch.json', import.meta.url), 'utf8'));
    expect(parseWatch(committed)).toEqual({ problems: [], watch: DEFAULT_WATCH });
  });

  it('accepts a list of screens and a missing "screens" (= every screen)', () => {
    expect(parseWatch({ ...DEFAULT_WATCH, screens: ['578'] }).watch?.screens).toEqual(['578']);
    const { screens: _omit, ...noScreens } = DEFAULT_WATCH;
    expect(parseWatch(noScreens).watch?.screens).toEqual([]);
  });

  it('inhibitPrefix: "Inhibit" when missing, trimmed, never empty', () => {
    const { inhibitPrefix: _omit, ...noPrefix } = DEFAULT_WATCH;
    expect(parseWatch(noPrefix).watch?.inhibitPrefix).toBe('Inhibit');
    expect(parseWatch({ ...DEFAULT_WATCH, inhibitPrefix: ' Stop ' }).watch?.inhibitPrefix).toBe('Stop');
    expect(parseWatch({ ...DEFAULT_WATCH, inhibitPrefix: '  ' }).problems[0]).toMatch(/^"inhibitPrefix"/);
    expect(parseWatch({ ...DEFAULT_WATCH, inhibitPrefix: 3 }).problems[0]).toMatch(/^"inhibitPrefix"/);
  });

  it('refuses bad shapes', () => {
    expect(parseWatch([]).problems).toEqual(['must be a JSON object']);
    expect(parseWatch({ ...DEFAULT_WATCH, setupEndpoint: 'assetMonitoring/x' }).problems[0]).toMatch(/^"setupEndpoint"/);
    expect(parseWatch({ ...DEFAULT_WATCH, liveEndpoint: 3 }).problems[0]).toMatch(/^"liveEndpoint"/);
    expect(parseWatch({ ...DEFAULT_WATCH, anchorLabel: '  ' }).problems[0]).toMatch(/^"anchorLabel"/);
    expect(parseWatch({ ...DEFAULT_WATCH, screens: [578] }).problems[0]).toMatch(/^"screens"/);
  });
});
