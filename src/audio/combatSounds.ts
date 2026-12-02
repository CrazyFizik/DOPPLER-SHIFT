import type { CombatFeedbackEntry } from '../game/combatFeedback';

/** An echo ping for an outgoing hit and a low falling alarm for hull damage. */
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

  /** Morse timing of the SOS call, s: dot, dash, the gap inside a letter and between letters. */
  const MORSE = { dot: 0.08, dash: 0.24, gap: 0.08, letter: 0.24 };
  const heard = new Set<number>();
  /** A newly heard SOS beacon: a quiet ··· ––– ··· in Morse, once per caller. */
  function distress(ids: readonly number[]): void {
    const fresh = ids.filter((id) => !heard.has(id));
    for (const id of fresh) heard.add(id);
    if (fresh.length === 0 || !enabled || document.hidden || audio?.state !== 'running') return;
    let at = audio.currentTime + 0.05;
    for (const letter of [['dot', 'dot', 'dot'], ['dash', 'dash', 'dash'], ['dot', 'dot', 'dot']] as const) {
      for (const mark of letter) {
        const end = at + MORSE[mark];
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        tone.type = 'sine';
        tone.frequency.setValueAtTime(700, at);
        gain.gain.setValueAtTime(0.001, at);
        gain.gain.exponentialRampToValueAtTime(0.035, at + 0.01);
        gain.gain.setValueAtTime(0.035, end - 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, end);
        tone.connect(gain);
        gain.connect(audio.destination);
        tone.onended = () => { tone.disconnect(); gain.disconnect(); };
        tone.start(at);
        tone.stop(end);
        at = end + MORSE.gap;
      }
      at += MORSE.letter - MORSE.gap;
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
    if (damage) {
      // Hull damage: a low falling alarm.
      tone('triangle', 240, 90, start, 0.42, 0.09);
      return;
    }
    // Our hit: an echo ping. A short ping whose pitch drops like a receding Doppler echo, and a
    // quieter, lower echo a quarter second later.
    tone('sine', 1_400, 1_050, start, 0.18, 0.08);
    tone('sine', 1_250, 940, start + 0.25, 0.22, 0.028);
  };

  /** One enveloped oscillator note: a pitch glide from `from` to `to` Hz over `length` s. */
  function tone(type: OscillatorType, from: number, to: number, start: number, length: number, peak: number): void {
    if (!audio) return;
    const end = start + length;
    const note = audio.createOscillator();
    const gain = audio.createGain();
    note.type = type;
    note.frequency.setValueAtTime(from, start);
    note.frequency.exponentialRampToValueAtTime(to, end);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    note.connect(gain);
    gain.connect(audio.destination);
    note.onended = () => { note.disconnect(); gain.disconnect(); };
    note.start(start);
    note.stop(end);
  }
  return Object.assign(play, { seeker, distress });
}
