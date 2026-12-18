// Settings: .env (SDLC §4.5) and config/watch.json. Entry points load .env with dotenv;
// this module only reads the env object it is given, so tests can pass their own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MODES = ['discover', 'log', 'write'] as const;
export type Mode = (typeof MODES)[number];

/** config/watch.json: where the recommendation is (SDLC §4.2). */
export interface WatchConfig {
  /** The screen's setup answer, with the "Recommendation:" frame and its text. */
  setupEndpoint: string;
  /** The live display state, which can replace a text with a live label. */
  liveEndpoint: string;
  /** The label in front of the recommendation. */
  anchorLabel: string;
  /** Screen ids to watch; empty = every screen that has the label. */
  screens: string[];
  /** A text that starts with this (any case) means Write_inhibit = true (SRW-FR-17). */
  inhibitPrefix: string;
}

export interface Config {
  mode: Mode;
  cerebraUrl: string;
  headless: boolean;
  browserChannel: string;
  profileDir: string;
  dataDir: string;
  staleAfterSec: number;
  setupReloadMin: number;
  emitInitial: boolean;
  saveRaw: boolean;
  rawKeepDays: number;
  /** The gateway's address for Write_inhibit (stage 3). */
  writeUrl: string | null;
  writeToken: string | null;
  writeTimeoutMs: number;
  watcherName: string;
  watch: WatchConfig;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Bad settings:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

export const DEFAULT_WATCH_FILE = 'config/watch.json';

type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Reads and checks every setting. Throws ConfigError listing all problems at once. Never puts a value in a message. */
export function loadConfig(
  env: Env = process.env,
  opts: { mode?: Mode; watchFile?: string; cwd?: string } = {},
): Config {
  const problems: string[] = [];
  const cwd = opts.cwd ?? process.cwd();
  const str = (name: string): string | null => {
    const v = env[name]?.trim();
    return v ? v : null;
  };

  const modeRaw = opts.mode ?? str('SRW_MODE') ?? 'log';
  if (!(MODES as readonly string[]).includes(modeRaw)) {
    problems.push(`SRW_MODE must be one of ${MODES.join(', ')}`);
  }
  const mode = modeRaw as Mode;

  const cerebraUrl = str('CEREBRA_URL');
  if (!cerebraUrl) {
    problems.push('CEREBRA_URL is required (the SELO-3 Process View address)');
  } else if (!isWebUrl(cerebraUrl)) {
    problems.push('CEREBRA_URL must be an https:// address');
  }

  const bool = (name: string, def: boolean): boolean => {
    const v = str(name);
    if (v === null) return def;
    const lower = v.toLowerCase();
    if (['true', '1', 'yes'].includes(lower)) return true;
    if (['false', '0', 'no'].includes(lower)) return false;
    problems.push(`${name} must be true or false`);
    return def;
  };
  const int = (name: string, def: number, min: number): number => {
    const v = str(name);
    if (v === null) return def;
    if (!/^\d+$/.test(v) || Number(v) < min) {
      problems.push(`${name} must be a whole number, at least ${min}`);
      return def;
    }
    return Number(v);
  };

  const writeUrl = str('WRITE_URL');
  const writeToken = str('WRITE_TOKEN');
  if (writeUrl && !isWebUrl(writeUrl, { privateHttp: true })) {
    problems.push('WRITE_URL must be https://, or http:// to localhost or a private address (10.x, 172.16-31.x, 192.168.x)');
  }
  if (mode === 'write' && !writeUrl) problems.push('WRITE_URL is required when SRW_MODE=write');
  if (mode === 'write' && !writeToken) problems.push('WRITE_TOKEN is required when SRW_MODE=write');

  const watchFile = path.resolve(cwd, opts.watchFile ?? DEFAULT_WATCH_FILE);
  let watch: WatchConfig | undefined;
  try {
    const parsed = parseWatch(JSON.parse(fs.readFileSync(watchFile, 'utf8')));
    problems.push(...parsed.problems.map((p) => `${path.relative(cwd, watchFile)}: ${p}`));
    watch = parsed.watch;
  } catch (e) {
    problems.push(`${path.relative(cwd, watchFile)} can't be read as JSON (${(e as Error).message})`);
  }

  const config: Config = {
    mode,
    cerebraUrl: cerebraUrl ?? '',
    headless: bool('HEADLESS', true),
    browserChannel: str('BROWSER_CHANNEL') ?? 'chromium',
    profileDir: path.resolve(cwd, str('PROFILE_DIR') ?? '.auth/profile'),
    dataDir: path.resolve(cwd, str('DATA_DIR') ?? 'data'),
    staleAfterSec: int('STALE_AFTER_SEC', 120, 10),
    setupReloadMin: int('SETUP_RELOAD_MIN', 10, 0),
    emitInitial: bool('EMIT_INITIAL', true),
    saveRaw: bool('SAVE_RAW', false),
    rawKeepDays: int('RAW_KEEP_DAYS', 7, 1),
    writeUrl,
    writeToken,
    writeTimeoutMs: int('WRITE_TIMEOUT_MS', 5000, 100),
    watcherName: str('WATCHER_NAME') ?? os.hostname(),
    watch: watch ?? DEFAULT_WATCH,
  };

  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

export const DEFAULT_WATCH: WatchConfig = {
  setupEndpoint: '/assetMonitoring/getHMISubsystemMetaData/',
  liveEndpoint: '/assetMonitoring/getHmiParameterState/',
  anchorLabel: 'Recommendation:',
  screens: [],
  inhibitPrefix: 'Inhibit',
};

/** Checks the shape of config/watch.json (SDLC §4.5). */
export function parseWatch(raw: unknown): { watch?: WatchConfig; problems: string[] } {
  const problems: string[] = [];
  if (!isObject(raw)) return { problems: ['must be a JSON object'] };

  for (const key of ['setupEndpoint', 'liveEndpoint'] as const) {
    const v = raw[key];
    if (typeof v !== 'string' || !v.startsWith('/')) {
      problems.push(`"${key}" must be a path starting with "/", e.g. "${DEFAULT_WATCH[key]}"`);
    }
  }
  if (typeof raw.anchorLabel !== 'string' || raw.anchorLabel.trim() === '') {
    problems.push('"anchorLabel" must be the label in front of the recommendation, e.g. "Recommendation:"');
  }
  const screens = raw.screens ?? [];
  if (!isStringArray(screens)) problems.push('"screens" must be a list of screen ids (an empty list means every screen)');
  const inhibitPrefix = raw.inhibitPrefix ?? DEFAULT_WATCH.inhibitPrefix;
  if (typeof inhibitPrefix !== 'string' || inhibitPrefix.trim() === '') {
    problems.push('"inhibitPrefix" must be the start of a text that means Write_inhibit = true, e.g. "Inhibit"');
  }

  if (problems.length > 0) return { problems };
  return {
    problems,
    watch: {
      setupEndpoint: raw.setupEndpoint as string,
      liveEndpoint: raw.liveEndpoint as string,
      anchorLabel: raw.anchorLabel as string,
      screens: screens as string[],
      inhibitPrefix: (inhibitPrefix as string).trim(),
    },
  };
}

/** https://, or http:// for this machine only, or also for a private address when `privateHttp` (SRW-E16). */
function isWebUrl(value: string, opts: { privateHttp?: boolean } = {}): boolean {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  if (u.protocol === 'https:') return true;
  if (u.protocol !== 'http:') return false;
  return LOCAL_HOSTS.has(u.hostname) || (opts.privateHttp === true && isPrivateIPv4(u.hostname));
}

/** 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16. Names are refused: they could point anywhere. */
export function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}
