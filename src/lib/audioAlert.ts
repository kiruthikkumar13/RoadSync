import type { DefectType } from '../shared/types';

let audioCtx: AudioContext | null = null;
const lastBeepByType = new Map<string, number>();

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

/**
 * Call inside a user click gesture (e.g. "Start Live Camera") so mobile
 * browsers allow subsequent automatic beep alerts while driving.
 */
export function unlockAudio(): void {
  getAudioContext();
}

export interface BeepOptions {
  enabled: boolean;
  volume: number; // 0..1
  cooldownMs: number;
  force?: boolean;
}

function playTone(
  ctx: AudioContext,
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  gainPeak: number,
  wave: OscillatorType = 'sine'
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = wave;
  osc.frequency.setValueAtTime(frequency, ctx.currentTime + startOffsetSec);

  const t0 = ctx.currentTime + startOffsetSec;
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.01, gainPeak), t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + durationSec + 0.02);
}

/**
 * Synthesizes crisp, short driver-safe beep alerts:
 *  - pothole / test: high double-chirp (880 -> 1175 Hz)
 *  - crack / other_damage: single 660 Hz tone
 *  - edge_failure: 740 Hz tone
 *  - waterlogging: 520 Hz tone
 *  - not_road: low warning descent (330 -> 250 Hz triangle wave)
 * Returns true if the alert fired (respects per-type cooldown).
 */
export function playDetectionBeep(
  alertKind: DefectType | 'test' | 'not_road',
  opts: BeepOptions
): boolean {
  if (!opts.enabled && !opts.force) return false;

  const now = Date.now();
  const effectiveCooldown = alertKind === 'not_road' ? Math.max(3000, opts.cooldownMs) : opts.cooldownMs;
  if (!opts.force) {
    const prev = lastBeepByType.get(alertKind) ?? 0;
    if (now - prev < effectiveCooldown) {
      return false;
    }
    lastBeepByType.set(alertKind, now);
  }

  const ctx = getAudioContext();
  if (!ctx) return false;

  const vol = Math.max(0.05, Math.min(1.0, opts.volume)) * 0.45;

  if (alertKind === 'not_road') {
    playTone(ctx, 330, 0, 0.14, vol * 0.9, 'triangle');
    playTone(ctx, 250, 0.16, 0.16, vol * 0.85, 'triangle');
  } else if (alertKind === 'pothole' || alertKind === 'test') {
    playTone(ctx, 880, 0, 0.09, vol);
    playTone(ctx, 1175, 0.11, 0.1, vol);
  } else if (alertKind === 'edge_failure') {
    playTone(ctx, 740, 0, 0.11, vol * 0.9);
  } else if (alertKind === 'waterlogging') {
    playTone(ctx, 520, 0, 0.12, vol * 0.8);
  } else {
    playTone(ctx, 660, 0, 0.085, vol * 0.85);
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(
        alertKind === 'not_road' ? [120, 60, 120] : alertKind === 'pothole' ? [70, 40, 70] : [55]
      );
    } catch {
      // Ignore unsupported vibration
    }
  }

  return true;
}

export function resetBeepCooldowns(): void {
  lastBeepByType.clear();
}
