// Which parts of a torpedo burst the plot draws (SETTINGS · HIT EFFECTS): each can be switched off.
// The choice is a per-viewer convenience kept in the browser; without storage every part is on.

export interface HitEffects {
  /** A white flash at the burst for 0.2 s. */
  flash: boolean;
  /** An expanding shock ring. */
  shockwave: boolean;
  /** Six to ten sparks flying out and fading. */
  debris: boolean;
  /** The struck contact's place blinks briefly. */
  blink: boolean;
}

const KEY = 'doppler-shift.hit-effects';
export const HIT_EFFECT_NAMES: Record<keyof HitEffects, string> = {
  flash: 'FLASH', shockwave: 'SHOCKWAVE', debris: 'DEBRIS', blink: 'TARGET BLINK',
};

function load(): HitEffects {
  const all: HitEffects = { flash: true, shockwave: true, debris: true, blink: true };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<HitEffects>;
    for (const key of Object.keys(all) as (keyof HitEffects)[]) if (typeof saved[key] === 'boolean') all[key] = saved[key]!;
  } catch {
    // No storage (private window, blocked): every effect stays on.
  }
  return all;
}

export const HIT_EFFECTS: HitEffects = load();

export function setHitEffect(key: keyof HitEffects, on: boolean): void {
  HIT_EFFECTS[key] = on;
  try {
    localStorage.setItem(KEY, JSON.stringify(HIT_EFFECTS));
  } catch {
    // Not saved: it holds for this session.
  }
}
