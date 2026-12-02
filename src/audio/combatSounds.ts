import type { CombatFeedbackEntry } from '../game/combatFeedback';

/** A rising confirmation for an outgoing hit and a low falling alarm for hull damage. */
export function createCombatSounds(button: HTMLButtonElement) {
  let audio: AudioContext | undefined;
  let enabled = true;
  let lastId = -1;

  function unlock(): void {
    if (!enabled || !window.AudioContext) return;
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  }
  // Browsers require a user gesture before the bridge can play sound.
  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock);
  button.addEventListener('click', () => {
    enabled = !enabled;
    button.setAttribute('aria-pressed', String(enabled));
    if (enabled) unlock();
  });

  /** A short dry click, as a range switch on an old console (the scope's range steps). */
  function click(): void {
    if (!enabled || document.hidden || audio?.state !== 'running') return;
    const start = audio.currentTime;
    const end = start + 0.03;
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.type = 'square';
    tone.frequency.setValueAtTime(1_400, start);
    tone.frequency.exponentialRampToValueAtTime(500, end);
    gain.gain.setValueAtTime(0.05, start);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    tone.connect(gain);
    gain.connect(audio.destination);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(start);
    tone.stop(end);
  }
  document.addEventListener('scope-range', click);

  /** Real seconds between the seeker warning's double beeps while a radar seeker homes on us. */
  const SEEKER_REPEAT_S = 1.2;
  let nextSeekerBeep = 0;
  /**
   * The SEEKER warning: a high double beep, repeated while a torpedo's own radar homes on us.
   * Semi-active, anti-radiation and infrared seekers are silent, so they give none.
   */
  function seeker(active: boolean): void {
    if (!active || !enabled || document.hidden || audio?.state !== 'running') return;
    if (audio.currentTime < nextSeekerBeep) return;
    nextSeekerBeep = audio.currentTime + SEEKER_REPEAT_S;
    for (const offset of [0, 0.16]) {
      const start = audio.currentTime + offset;
      const end = start + 0.1;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.type = 'square';
      tone.frequency.setValueAtTime(1_250, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.06, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, end);
      tone.connect(gain);
      gain.connect(audio.destination);
      tone.onended = () => { tone.disconnect(); gain.disconnect(); };
      tone.start(start);
      tone.stop(end);
    }
  }

  const play = (entries: readonly CombatFeedbackEntry[]): void => {
    const latest = entries[entries.length - 1];
    if (!latest || latest.id === lastId) return;
    let hit = false;
    let damage = false;
    for (let i = entries.length - 1; i >= 0 && entries[i].id > lastId; i--) {
      hit ||= entries[i].kind === 'hit';
      damage ||= entries[i].kind === 'damage';
    }
    lastId = latest.id;
    if ((!hit && !damage) || !enabled || document.hidden || audio?.state !== 'running') return;
    const start = audio.currentTime;
    const end = start + (damage ? 0.42 : 0.26);
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.type = damage ? 'triangle' : 'sine';
    tone.frequency.setValueAtTime(damage ? 240 : 520, start);
    tone.frequency.exponentialRampToValueAtTime(damage ? 90 : 810, end);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(0.09, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    tone.connect(gain);
    gain.connect(audio.destination);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(start);
    tone.stop(end);
  };
  return Object.assign(play, { seeker });
}
