'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';

// Live signals. The server bumps a topic whenever something in it changes; the message carries no
// data, so screens just load again through their usual (secure) functions. AppProvider listens to
// Supabase Realtime and calls emitLive; screens subscribe with useLive.

export type LiveTopic =
  | 'settings'
  // A private setting changed (admins only; players never get it).
  | 'settings_private'
  | 'games'
  | 'plans'
  | 'tasks'
  | 'withdrawals'
  | 'deposits'
  | 'sms'
  | 'players'
  | 'devices'
  | 'orders'
  | 'promos'
  | 'crypto'
  | 'audit'
  | 'me';

export type LiveStatus = 'connecting' | 'live' | 'offline';

/** The topics in the live_topics table (`me` is the player's own signal, not a row there). */
export const LIVE_TOPICS: readonly LiveTopic[] = [
  'settings',
  'settings_private',
  'games',
  'plans',
  'tasks',
  'withdrawals',
  'deposits',
  'sms',
  'players',
  'devices',
  'orders',
  'promos',
  'crypto',
  'audit',
];

export const isLiveTopic = (value: unknown): value is LiveTopic =>
  value === 'me' || (typeof value === 'string' && (LIVE_TOPICS as readonly string[]).includes(value));

type Listener = () => void;
const listeners = new Map<LiveTopic, Set<Listener>>();

function call(fn: Listener) {
  try {
    fn();
  } catch (err) {
    // One broken screen must not stop the others from updating.
    console.error(err);
  }
}

/** Tells every screen listening to `topic` that it changed. Used by AppProvider only. */
export function emitLive(topic: LiveTopic) {
  const set = listeners.get(topic);
  if (set) [...set].forEach(call);
}

/** Every screen loads again, once each: after a reconnect or when the tab was hidden a while. */
export function emitAllLive() {
  const all = new Set<Listener>();
  listeners.forEach((set) => set.forEach((fn) => all.add(fn)));
  all.forEach(call);
}

/** Calls `fn` whenever `topic` changes; returns the unsubscribe function. */
export function onLive(topic: LiveTopic, fn: () => void): () => void {
  // A wrapper per subscription, so subscribing the same function twice stays two subscriptions.
  const entry: Listener = () => fn();
  let set = listeners.get(topic);
  if (!set) listeners.set(topic, (set = new Set()));
  set.add(entry);
  return () => {
    set.delete(entry);
  };
}

/**
 * Calls the latest `fn` (debounced, default 400 ms) whenever any of `topics` changes. A burst of
 * changes runs `fn` once, at most `debounceMs` after the first one, so a busy topic can't hold it
 * back forever.
 */
export function useLive(topics: LiveTopic | readonly LiveTopic[], fn: () => void, debounceMs = 400) {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });
  // A stable key, so passing a new array literal each render doesn't resubscribe.
  const key = (typeof topics === 'string' ? [topics] : [...new Set(topics)]).sort().join(',');

  useEffect(() => {
    if (!key) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const changed = () => {
      // Changes arriving while a run is already scheduled are covered by it: Realtime only
      // reports a change once it is committed, so the scheduled load will see it.
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        fnRef.current();
      }, debounceMs);
    };
    const offs = (key.split(',') as LiveTopic[]).map((topic) => onLive(topic, changed));
    return () => {
      offs.forEach((off) => off());
      if (timer !== null) clearTimeout(timer);
    };
  }, [key, debounceMs]);
}

// Realtime connection state, for the "Live" indicator.
let status: LiveStatus = 'connecting';
const statusListeners = new Set<Listener>();

/** Used by AppProvider only. */
export function setLiveStatus(next: LiveStatus) {
  if (next === status) return;
  status = next;
  statusListeners.forEach(call);
}

function subscribeStatus(fn: Listener) {
  statusListeners.add(fn);
  return () => {
    statusListeners.delete(fn);
  };
}

const getStatus = () => status;
const getServerStatus = (): LiveStatus => 'connecting';

/** Realtime connection state: 'connecting' at first, then 'live' or 'offline'. */
export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(subscribeStatus, getStatus, getServerStatus);
}
