// The events of SDLC §4.3.
import crypto from 'node:crypto';
import type { Snapshot } from './state';

export type EventType =
  | 'recommendation_initial'
  | 'recommendation_changed'
  | 'inhibit_write'
  | 'data_stale'
  | 'data_resumed'
  | 'session_expired'
  | 'watcher_started'
  | 'watcher_stopped';

export interface WatchEvent {
  eventId: string;
  type: EventType;
  ts: string;
  watcher: string;
  [field: string]: unknown;
}

/** Same key and change number → same id, so a repeat after a crash can be dropped (SRW-E8). */
export function recommendationEventId(key: string, version: number): string {
  return crypto.createHash('sha256').update(`${key}@${version}`).digest('hex').slice(0, 32);
}

export function randomEventId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

export function recommendationEvent(args: {
  kind: 'initial' | 'changed';
  watcher: string;
  at: Date;
  endpoint: string;
  key: string;
  version: number;
  current: Snapshot;
  previous?: Snapshot;
  changes?: Record<string, { old: unknown; new: unknown }>;
}): WatchEvent {
  return {
    eventId: recommendationEventId(args.key, args.version),
    type: args.kind === 'initial' ? 'recommendation_initial' : 'recommendation_changed',
    ts: args.at.toISOString(),
    watcher: args.watcher,
    endpoint: args.endpoint,
    key: args.key,
    version: args.version,
    screenId: args.current.screenId,
    text: args.current.text,
    ...(args.changes ? { changes: args.changes } : {}),
    ...(args.previous ? { previous: args.previous } : {}),
    current: args.current,
  };
}

export function watcherEvent(
  type: Exclude<EventType, 'recommendation_initial' | 'recommendation_changed'>,
  watcher: string,
  at: Date,
  extra: Record<string, unknown> = {},
): WatchEvent {
  return { eventId: randomEventId(), type, ts: at.toISOString(), watcher, ...extra };
}
