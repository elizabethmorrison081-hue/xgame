// Game audio. Short effects are decoded once and played through the Web Audio API, so they start
// instantly and can overlap. Music either loops a decoded buffer (short loops, which then repeat
// without a gap) or streams from an <audio> element (long tracks). Everything runs through one
// AudioContext, so the volume levels hold on iPhones too, where <audio>.volume can't be changed.
//
// Browsers only let a page make sound once the player has tapped, clicked or pressed a key. The
// AudioContext is created on the first such gesture; effects asked for before then are skipped and
// music starts with the first tap.

import { useEffect, useSyncExternalStore } from 'react';

/** A sound file and how loud it plays (1 = as recorded). */
export type Sound = { src: string; volume: number };
/** Background music. A short loop gives its exact musical length so each repeat lands on the beat. */
export type Music = Sound & { loopSeconds?: number };
export type SoundSettings = { effects: boolean; music: boolean };
/** A sound that is playing, or about to. */
export type Playing = { stop: (fadeSeconds?: number) => void };

const STORAGE_KEY = 'xgame:sound';
const DEFAULT_SETTINGS: SoundSettings = { effects: true, music: true };
/** An effect that can't start this soon after it was asked for is dropped rather than played late. */
const STALE_MS = 300;
const SILENT: Playing = { stop: () => {} };

// ---------------------------------------------------------------------------
// Settings, kept per device.

let settings: SoundSettings | null = null;
const listeners = new Set<() => void>();

function currentSettings(): SoundSettings {
  if (!settings) {
    settings = DEFAULT_SETTINGS;
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (saved && typeof saved === 'object') {
        const s = saved as Partial<SoundSettings>;
        settings = { effects: s.effects !== false, music: s.music !== false };
      }
    } catch {
      // Storage blocked (private browsing): keep the defaults.
    }
  }
  return settings;
}

export function setSoundSettings(patch: Partial<SoundSettings>) {
  settings = { ...currentSettings(), ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Not saved, but still applies until the page is closed.
  }
  listeners.forEach((listener) => listener());
  if (engine) applyLevels(engine);
  updateTracks();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The player's sound settings; re-renders when they change. */
export function useSoundSettings(): SoundSettings {
  return useSyncExternalStore(subscribe, currentSettings, () => DEFAULT_SETTINGS);
}

// ---------------------------------------------------------------------------
// Output.

type Engine = { ctx: AudioContext; effects: GainNode; music: GainNode };
let engine: Engine | null = null;

/** The audio output. Null until the page has had a gesture, or where Web Audio is missing. */
function getEngine(): Engine | null {
  if (engine || typeof window === 'undefined') return engine;
  const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  // Created before any tap, the context could only start suspended (and browsers warn about it).
  if (!Context || navigator.userActivation?.hasBeenActive === false) return null;
  let e: Engine;
  try {
    const ctx = new Context({ latencyHint: 'interactive' });
    e = { ctx, effects: ctx.createGain(), music: ctx.createGain() };
  } catch {
    return null;
  }
  const s = currentSettings();
  e.effects.gain.value = s.effects ? 1 : 0;
  e.music.gain.value = s.music ? 1 : 0;
  e.effects.connect(e.ctx.destination);
  e.music.connect(e.ctx.destination);
  // Older iPhones only open the audio output once something has played during a tap.
  const blank = e.ctx.createBufferSource();
  blank.buffer = e.ctx.createBuffer(1, 1, e.ctx.sampleRate);
  blank.connect(e.ctx.destination);
  blank.start();
  engine = e;
  for (const src of [...files.keys()]) void decode(e, src);
  return e;
}

function applyLevels(e: Engine) {
  const s = currentSettings();
  const t = e.ctx.currentTime;
  e.effects.gain.setTargetAtTime(s.effects ? 1 : 0, t, 0.02);
  e.music.gain.setTargetAtTime(s.music ? 1 : 0, t, 0.05);
}

let listening = false;
let suspendTimer: ReturnType<typeof setTimeout> | undefined;

function listenForGestures() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const onGesture = () => {
    const e = getEngine();
    // Also wakes the output after iOS interrupts it (a call, or switching apps).
    if (e && e.ctx.state !== 'running') void e.ctx.resume().catch(() => {});
    updateTracks();
  };
  for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click']) {
    window.addEventListener(type, onGesture, { capture: true, passive: true });
  }
  // Leaving the page silences everything; the output sleeps once music has faded, to save battery.
  document.addEventListener('visibilitychange', () => {
    clearTimeout(suspendTimer);
    updateTracks();
    if (!engine) return;
    const ctx = engine.ctx;
    if (document.visibilityState === 'hidden') {
      voices.forEach((voice) => voice.stop(0.05));
      suspendTimer = setTimeout(() => void ctx.suspend().catch(() => {}), 600);
    } else {
      void ctx.resume().catch(() => {});
    }
  });
}

// ---------------------------------------------------------------------------
// Files.

const files = new Map<string, Promise<ArrayBuffer | null>>();
const buffers = new Map<string, Promise<AudioBuffer | null>>();

function fetchFile(src: string) {
  let file = files.get(src);
  if (!file) {
    file = fetch(src)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null);
    files.set(src, file);
    // A failed download is tried again next time rather than leaving the sound silent.
    void file.then((data) => {
      if (!data) files.delete(src);
    });
  }
  return file;
}

function decode(e: Engine, src: string) {
  let buffer = buffers.get(src);
  if (!buffer) {
    buffer = fetchFile(src)
      .then((data) => (data ? e.ctx.decodeAudioData(data) : null))
      .catch(() => null);
    buffers.set(src, buffer);
    void buffer.then((decoded) => {
      files.delete(src);
      if (!decoded) buffers.delete(src);
    });
  }
  return buffer;
}

/** Downloads these effects while the page is open so the first play is instant. */
export function usePreloadSounds(sounds: readonly Sound[]) {
  useEffect(() => {
    listenForGestures();
    for (const sound of sounds) {
      if (engine) void decode(engine, sound.src);
      else void fetchFile(sound.src);
    }
  }, [sounds]);
}

// ---------------------------------------------------------------------------
// Effects.

const voices = new Set<Playing>();

/**
 * Plays an effect (when sound effects are on). `rate` speeds it up or slows it down, pitch
 * included; `volume` scales the sound's own level.
 */
export function playSound(sound: Sound, { rate = 1, volume = 1 }: { rate?: number; volume?: number } = {}): Playing {
  const e = getEngine();
  if (!e || !currentSettings().effects) return SILENT;
  const askedAt = performance.now();
  let voice: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  let cancelled = false;
  const fresh = () => !cancelled && performance.now() - askedAt <= STALE_MS;

  const playing: Playing = {
    stop(fadeSeconds = 0.1) {
      cancelled = true;
      if (!voice) return;
      const { source, gain } = voice;
      const t = e.ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0, t + fadeSeconds);
      try {
        source.stop(t + fadeSeconds + 0.02);
      } catch {
        // Already stopped.
      }
    },
  };

  void decode(e, sound.src).then((buffer) => {
    if (!buffer || !fresh()) return;
    const start = () => {
      if (!fresh()) return;
      const source = e.ctx.createBufferSource();
      const gain = e.ctx.createGain();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      gain.gain.value = sound.volume * volume;
      source.connect(gain).connect(e.effects);
      source.onended = () => {
        gain.disconnect();
        voices.delete(playing);
      };
      source.start();
      voice = { source, gain };
      voices.add(playing);
    };
    if (e.ctx.state === 'running') start();
    else void e.ctx.resume().then(start, () => {});
  });

  return playing;
}

// ---------------------------------------------------------------------------
// Music.

type Track = { update: () => void; dispose: () => void };
const tracks = new Set<Track>();

const FADE_IN = 1.2;
const FADE_OUT = 0.4;

/** Starts or stops each track to match the page and the settings. */
function updateTracks() {
  tracks.forEach((track) => track.update());
}

function fadeTo(e: Engine, gain: GainNode, value: number, seconds: number) {
  const t = e.ctx.currentTime;
  gain.gain.cancelScheduledValues(t);
  gain.gain.setValueAtTime(gain.gain.value, t);
  gain.gain.linearRampToValueAtTime(value, t + seconds);
}

/** A short loop, decoded and re-queued every `loopSeconds` on the audio clock so it never gaps. */
function loopTrack(music: Music & { loopSeconds: number }, wanted: () => boolean): Track {
  let live: { gain: GainNode; sources: Set<AudioBufferSourceNode>; timer: ReturnType<typeof setInterval> } | null = null;
  let loading = false;

  function stop(e: Engine) {
    if (!live) return;
    const { gain, sources, timer } = live;
    live = null;
    clearInterval(timer);
    fadeTo(e, gain, 0, FADE_OUT);
    const end = e.ctx.currentTime + FADE_OUT + 0.05;
    sources.forEach((source) => {
      try {
        source.stop(end);
      } catch {
        // Already stopped.
      }
    });
    setTimeout(() => gain.disconnect(), (FADE_OUT + 0.3) * 1000);
  }

  function start(e: Engine) {
    loading = true;
    void decode(e, music.src).then((buffer) => {
      loading = false;
      if (!buffer || live || !wanted()) return;
      const gain = e.ctx.createGain();
      gain.gain.value = 0;
      gain.connect(e.music);
      fadeTo(e, gain, music.volume, FADE_IN);
      const sources = new Set<AudioBufferSourceNode>();
      let next = e.ctx.currentTime + 0.05;
      // Repeats are queued a couple of seconds ahead. Each starts exactly one loop after the last,
      // whatever silence the MP3 decoder adds around the audio.
      const queue = () => {
        while (next < e.ctx.currentTime + 2) {
          const source = e.ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(gain);
          source.onended = () => {
            source.disconnect();
            sources.delete(source);
          };
          source.start(next);
          sources.add(source);
          next += music.loopSeconds;
        }
      };
      queue();
      live = { gain, sources, timer: setInterval(queue, 500) };
    });
  }

  return {
    update() {
      const e = getEngine();
      if (!e) return;
      if (!wanted()) stop(e);
      else if (!live && !loading) start(e);
    },
    dispose() {
      if (engine) stop(engine);
    },
  };
}

/** A long track, streamed by an <audio> element so it isn't held decoded in memory. */
function streamTrack(music: Music, wanted: () => boolean): Track {
  let element: HTMLAudioElement | null = null;
  let gain: GainNode | null = null;
  let playing = false;
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;

  function setUp(e: Engine) {
    const audio = new Audio(music.src);
    audio.loop = true;
    audio.preload = 'auto';
    try {
      const output = e.ctx.createGain();
      output.gain.value = 0;
      e.ctx.createMediaElementSource(audio).connect(output).connect(e.music);
      gain = output;
    } catch {
      // No Web Audio route: play the element directly at the track's level.
      audio.volume = Math.min(1, music.volume);
    }
    element = audio;
    return audio;
  }

  return {
    update() {
      const e = getEngine();
      if (!e) return;
      if (wanted() && !playing) {
        const audio = element ?? setUp(e);
        playing = true;
        clearTimeout(pauseTimer);
        if (gain) fadeTo(e, gain, music.volume, FADE_IN);
        // Refused until the player taps; the next tap calls update() again.
        audio.play().catch(() => {
          playing = false;
        });
      } else if (!wanted() && playing && element) {
        playing = false;
        const audio = element;
        if (gain) fadeTo(e, gain, 0, FADE_OUT);
        pauseTimer = setTimeout(() => audio.pause(), FADE_OUT * 1000 + 50);
      }
    },
    dispose() {
      clearTimeout(pauseTimer);
      playing = false;
      const audio = element;
      const output = gain;
      element = null;
      gain = null;
      if (!audio) return;
      if (output && engine) fadeTo(engine, output, 0, FADE_OUT);
      setTimeout(() => {
        audio.pause();
        // Stops the download too.
        audio.removeAttribute('src');
        audio.load();
        output?.disconnect();
      }, FADE_OUT * 1000 + 50);
    },
  };
}

/** Plays background music while the calling component is mounted (and music is on). */
export function useMusic(music: Music) {
  useEffect(() => {
    listenForGestures();
    let mounted = true;
    const wanted = () => mounted && currentSettings().music && document.visibilityState === 'visible';
    const { loopSeconds } = music;
    const track = loopSeconds ? loopTrack({ ...music, loopSeconds }, wanted) : streamTrack(music, wanted);
    tracks.add(track);
    track.update();
    return () => {
      mounted = false;
      tracks.delete(track);
      track.dispose();
    };
  }, [music]);
}
