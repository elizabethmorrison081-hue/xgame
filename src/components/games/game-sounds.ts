// Every game sound and how loud it plays. The files in src/assets/sounds were measured (loudness in
// LUFS) and each volume brings its sound to a target level: clicks -22 to -24; the bottle's whoosh
// -20 and its landings -17 to -19; Aviator's take-off -19 and fly-away -17; wins -14 to -15 and the
// failed sound -17; music -23, under everything else. Raise or lower a `volume` here to rebalance.
//
// The Bottle Flip flip/land/fall sounds, all the Aviator sounds and the Red or Black music are CC0
// (public domain) recordings from freesound.org (freesound.org/s/<id>), cut and levelled for the games:
//   flipsound    "Whoosh" by qubodup (60013) layered with "Bottle Slosh" by alegemaate (667272)
//   landsound    "BottlePut" by qubodup (184285): a half-full plastic bottle set down on a table
//   fallsound    "Water Bottle Drop" by austint30 (697601)
//   Aviator      music "Airport Lounge" by code_box (651533); take-off: a Cessna 172 engine by
//                TheRandomSoundByte2637 (737571) revved from idle; flew away: "Whoosh_Passby_Jet_Long"
//                by Nox_Sound (623015); cash out: "Cash Register Purchase" by Zott820 (209578)
//   Red or Black music "JAZZLOOP_120_bpm" by BaDoink (519621)
import aviatorCashOut from '@/assets/sounds/cashoutsound_for_aviator.mp3';
import aviatorFlewAway from '@/assets/sounds/flewawaysound_for_aviator.mp3';
import aviatorMusic from '@/assets/sounds/backgroundmusic_for_aviator.mp3';
import aviatorTakeOff from '@/assets/sounds/takeoffsound_for_aviator.mp3';
import bottleFall from '@/assets/sounds/fallsound_for_bottleflip.mp3';
import bottleFlip from '@/assets/sounds/flipsound_for_bottleflip.mp3';
import bottleLand from '@/assets/sounds/landsound_for_bottleflip.mp3';
import bottleMusic from '@/assets/sounds/background_sound_for_bottleflip.mp3';
import bottleVictory from '@/assets/sounds/victorysound_for_bottleflip.mp3';
import redOrBlackChoice from '@/assets/sounds/redorblackchoicebuttonclick.mp3';
import redOrBlackFailed from '@/assets/sounds/redorblack_failedchoicesound.mp3';
import redOrBlackMusic from '@/assets/sounds/backgroundmusic_for_redorblack.mp3';
import redOrBlackVictory from '@/assets/sounds/victorysound_for_redorblack.mp3';
import stakeClick from '@/assets/sounds/stakeamount_plusandminus_buttonclick.mp3';
import type { Music, Sound } from '@/lib/sound';

/** The stake box's − and + buttons and its quick amounts, in every game. */
export const STAKE_CLICK: Sound = { src: stakeClick, volume: 0.7 };

export const RED_OR_BLACK = {
  choice: { src: redOrBlackChoice, volume: 1.5 },
  failed: { src: redOrBlackFailed, volume: 0.85 },
  victory: { src: redOrBlackVictory, volume: 0.55 },
} satisfies Record<string, Sound>;

/** 96 beats at 120 BPM: the loop's exact length. */
export const RED_OR_BLACK_MUSIC: Music = { src: redOrBlackMusic, volume: 0.52, loopSeconds: 48 };

export const BOTTLE_FLIP = {
  flip: { src: bottleFlip, volume: 0.55 },
  /** Touching down upright on the table. */
  land: { src: bottleLand, volume: 0.85 },
  /** Tipping over onto its side, or hitting the floor. */
  fall: { src: bottleFall, volume: 1 },
  victory: { src: bottleVictory, volume: 1.1 },
} satisfies Record<string, Sound>;

export const BOTTLE_FLIP_MUSIC: Music = { src: bottleMusic, volume: 0.22 };

export const AVIATOR = {
  takeOff: { src: aviatorTakeOff, volume: 0.28 },
  flewAway: { src: aviatorFlewAway, volume: 0.27 },
  cashOut: { src: aviatorCashOut, volume: 0.75 },
} satisfies Record<string, Sound>;

/** 64 beats at 127 BPM: the loop's exact length, so it repeats seamlessly. */
export const AVIATOR_MUSIC: Music = { src: aviatorMusic, volume: 0.3, loopSeconds: (64 * 60) / 127 };

/** What each game page downloads up front (music streams or loads separately). */
export const RED_OR_BLACK_PRELOAD: readonly Sound[] = [STAKE_CLICK, ...Object.values(RED_OR_BLACK)];
export const BOTTLE_FLIP_PRELOAD: readonly Sound[] = [STAKE_CLICK, ...Object.values(BOTTLE_FLIP)];
export const AVIATOR_PRELOAD: readonly Sound[] = [STAKE_CLICK, ...Object.values(AVIATOR)];
