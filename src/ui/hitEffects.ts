// The effects of the two displays (SETTINGS · EFFECTS): each can be switched off. The choice is a
// per-viewer convenience kept in the browser. Without storage every part is on. A viewer whose system
// asks for reduced motion starts with the moving ones off.

export interface HitEffects {
  /** A white flash at the burst for 0.2 s. */
  flash: boolean;
  /** An expanding shock ring. */
  shockwave: boolean;
  /** Six to ten sparks flying out and fading. */
  debris: boolean;
  /** The struck contact's place blinks briefly. */
  blink: boolean;
  /** The picture loses its line sync when our own ship is hit. */
  tear: boolean;
  /** The tube folds up without electricity and opens again with it. */
  tube: boolean;
  /** The dashes of a LOCK or LAUNCH bearing run towards our ship. */
  running: boolean;
}

const KEY = 'doppler-shift.hit-effects';
export const HIT_EFFECT_NAMES: Record<keyof HitEffects, string> = {
  flash: 'FLASH', shockwave: 'SHOCKWAVE', debris: 'DEBRIS', blink: 'TARGET BLINK',
  tear: 'TORN PICTURE', tube: 'TUBE OFF / ON', running: 'RUNNING LINES',
};

function load(): HitEffects {
  const moving = !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const all: HitEffects = { flash: true, shockwave: true, debris: true, blink: true, tear: moving, tube: moving, running: moving };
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
