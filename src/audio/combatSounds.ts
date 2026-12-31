import { WeaponSounds } from './WeaponSounds';
import type { IBridgeCues } from '../game/BridgeCues';
import { eSoundGroup } from './enums';
import type { SoundSwitches } from './SoundSwitches';

/** An echo ping for an outgoing hit, a low falling alarm for hull damage and the bridge's switch clicks. */
export function createCombatSounds(switches: SoundSwitches) {
  let audio: AudioContext | undefined;
  let weapons: WeaponSounds | undefined;

  function unlock(): void {
    if (!window.AudioContext || !switches.On(eSoundGroup.Hits) && !switches.On(eSoundGroup.Signals)) return;
    audio ??= new AudioContext();
    weapons ??= new WeaponSounds(audio);
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  }
  // Browsers require a user gesture before the bridge can play sound.
  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock);
  // The switches are in SETTINGS. A click on one is the gesture that may start the sound.
  switches.OnChange(() => {
    unlock();
    if (!switches.On(eSoundGroup.Hits)) weapons?.Silence();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) weapons?.Silence();
  });

  /** Clicks closer than this are one press (a button and the range step it makes both ask), s. */
  const CLICK_GAP_S = 0.05;
  let lastClick = -Infinity;
  /**
   * A short dry click, as a switch on an old console: a pressed bridge button, a shortcut key
   * that does its work, a step of the scope's range.
   */
  function click(): void {
    if (!switches.On(eSoundGroup.Signals) || document.hidden || audio?.state !== 'running') return;
    if (audio.currentTime - lastClick < CLICK_GAP_S) return;
    lastClick = audio.currentTime;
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
  document.addEventListener('bridge-key', click);
  function pressable(target: EventTarget | null): boolean {
    const pressed = (target as Element | null)?.closest?.('button');
    return !!pressed && !pressed.disabled && pressed.getAttribute('aria-disabled') !== 'true';
  }
  // A button clicks as it goes down, as FIRE acts on the press. Enter, Space and scripted
  // activation (detail 0) have no press, so they click on activation.
  document.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && pressable(event.target)) click();
  }, { passive: true });
  document.addEventListener('click', (event) => {
    if (event.detail === 0 && pressable(event.target)) click();
  }, true);

  /** Real seconds between the seeker warning's double beeps while a radar seeker homes on us. */
  const SEEKER_REPEAT_S = 1.2;
  let nextSeekerBeep = 0;
  /**
   * The SEEKER warning: a high double beep, repeated while a torpedo's own radar homes on us.
   * Semi-active, anti-radiation and infrared seekers are silent, so they give none.
   */
  function seeker(active: boolean): void {
    if (!active || !switches.On(eSoundGroup.Signals) || document.hidden || audio?.state !== 'running') return;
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

  /** Real seconds between the calls of the SCRAM alarm. It lasts for hours of ship time, so it stays rare and soft. */
  const SCRAM_REPEAT_S = 6;
  let nextScramCall = 0;
  /** The reactor is down: two soft falling notes, again and again until it runs. */
  function scram(active: boolean): void {
    if (!active) {
      nextScramCall = 0;
      return;
    }
    if (!switches.On(eSoundGroup.Signals) || document.hidden || audio?.state !== 'running') return;
    if (audio.currentTime < nextScramCall) return;
    nextScramCall = audio.currentTime + SCRAM_REPEAT_S;
    for (const [offset, hz] of [[0, 392], [0.42, 311]] as const) {
      const start = audio.currentTime + offset;
      const end = start + 0.6;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.type = 'sine';
      tone.frequency.setValueAtTime(hz, start);
      gain.gain.setValueAtTime(0.0005, start);
      gain.gain.exponentialRampToValueAtTime(0.035, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0005, end);
      tone.connect(gain);
      gain.connect(audio.destination);
      tone.onended = () => { tone.disconnect(); gain.disconnect(); };
      tone.start(start);
      tone.stop(end);
    }
  }

  /** Morse timing of the SOS call, s: dot, dash, the gap inside a letter and between letters. */
  const MORSE = { dot: 0.08, dash: 0.24, gap: 0.08, letter: 0.24 };
  let heard = new Set<number>();
  /**
   * A newly keyed SOS beacon: a quiet ··· ––– ··· in Morse, once per call. A beacon that falls
   * silent and calls again keys it again.
   */
  function distress(ids: readonly number[]): void {
    const fresh = ids.filter((id) => !heard.has(id));
    heard = new Set(ids);
    if (fresh.length === 0 || !switches.On(eSoundGroup.Signals) || document.hidden || audio?.state !== 'running') return;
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

  function play(cues: IBridgeCues): void {
    if (!switches.On(eSoundGroup.Hits) || document.hidden || audio?.state !== 'running') return;
    weapons?.Play(cues);
  }

  return Object.assign(play, { seeker, scram, distress });
}
