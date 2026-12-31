import { afterEach, expect, test, vi } from 'vitest';
import { twinDefence } from './fixtures/defence';
import { createCombatSounds } from '../src/audio/combatSounds';
import { eSoundGroup } from '../src/audio/enums';
import { PdsRattle } from '../src/audio/PdsRattle';
import { SoundSwitches } from '../src/audio/SoundSwitches';
import { BridgeCues, type IBridgeCues } from '../src/game/BridgeCues';
import { eRoundEnd, eWeaponSignal } from '../src/sim/weapons/enums';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const starts: number[][] = [], notes: number[][] = [], stops: number[] = [];
  const audio = {
    currentTime: 10, sampleRate: 48000, destination: {}, state: 'running',
    createBuffer: vi.fn((_: number, length: number) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    }),
    createBufferSource: () => ({
      start: (time: number) => starts.push([time]), stop: () => stops.push(1), connect() {}, disconnect() {},
    }),
    createOscillator: () => {
      const note: number[] = [];
      return {
        frequency: {
          setValueAtTime(hz: number) { note.push(hz); },
          exponentialRampToValueAtTime(hz: number) { note.push(hz); },
        },
        start(time: number) { notes.push([...note, time]); },
        stop(time?: number) { if (time === undefined) stops.push(1); }, connect() {}, disconnect() {},
      };
    },
    createGain: () => ({
      gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {},
    }),
    resume: vi.fn(async () => {}),
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { AudioContext: function () { return audio; } });
  vi.stubGlobal('AudioContext', window.AudioContext);
  const switches = new SoundSwitches();
  const play = createCombatSounds(switches);
  const send = (fields: Partial<IBridgeCues>) => play({
    reset: false, flashes: [], fire: false, defence: false, lost: false, hit: false, damage: false, warning: false, ...fields,
  });
  return { doc, switches, audio, starts, notes, stops, send, play };
}

test('the opening rattle is short, deterministic and independent of game randomness', () => {
  const { audio } = fixture();
  for (const rate of [44_100, 48_000]) {
    audio.sampleRate = rate;
    const make = () => PdsRattle.Create(audio as unknown as AudioContext).getChannelData(0);
    const a = make(), b = make();
    expect(a.length).toBe(Math.round(rate * .485));
    expect(a.every((x, i) => x === b[i] && Number.isFinite(x))).toBe(true);
    const level = Math.sqrt(a.reduce((sum, sample) => sum + sample ** 2, 0) / a.length);
    expect(level).toBeGreaterThan(.01);
    expect(level).toBeLessThan(.08);
    expect(Math.abs(a.at(-1)!)).toBe(0);
  }
});

test('the four independent cues retain onset, rising kill, falling loss and outgoing echo', () => {
  const { doc, audio, starts, notes, send } = fixture();
  send({ fire: true });
  expect(starts).toEqual([]);
  doc.dispatchEvent(new Event('keydown'));
  send({ fire: true });
  expect(starts).toHaveLength(1);
  expect(notes).toEqual([]);
  audio.currentTime++;
  send({ fire: true, defence: true });
  expect(starts).toHaveLength(2);
  expect(audio.createBuffer).toHaveBeenCalledTimes(1);
  expect(notes.map(n => n[0])).toEqual([742, 994]);
  expect(notes[0][2]).toBeGreaterThan(11.2);
  expect(notes[1][2] - notes[0][2]).toBeCloseTo(.11);
  audio.currentTime++;
  send({ lost: true, defence: true, hit: true });
  expect(notes.slice(-2).map(n => n.slice(0, 2))).toEqual([[566, 559], [412, 392]]);
  audio.currentTime++;
  send({ hit: true });
  expect(notes.slice(-2).map(n => n.slice(0, 2))).toEqual([[1400, 1050], [1250, 940]]);
  send({ damage: true, lost: true, defence: true, hit: true });
  expect(notes.slice(6)).toEqual([[240, 90, 13]]);
});

test('muting, tab visibility and a suspended context do not enqueue or resume past notices', () => {
  const { doc, audio, switches, starts, notes, stops, play } = fixture();
  const feed = new BridgeCues(), scene = { blasts: [] };
  const step = (sequence: number) => play(feed.Read(scene, 1, [{ time: 1, sequence, kind: eWeaponSignal.Fire }], []));
  doc.dispatchEvent(new Event('keydown'));
  step(1);
  switches.Toggle(eSoundGroup.Hits);
  expect(stops).toHaveLength(1);
  step(2);
  switches.Toggle(eSoundGroup.Hits);
  step(2);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  step(3);
  doc.hidden = false;
  step(3);
  audio.state = 'suspended';
  step(4);
  audio.state = 'running';
  step(4);
  expect(starts).toHaveLength(1);
  expect(notes).toEqual([]);
  step(5);
  expect(starts).toHaveLength(2);
});

test('two local successes share a confirmation while a repeated batch and a witnessed distant flash stay quiet', () => {
  const { doc, starts, notes, play } = fixture();
  doc.dispatchEvent(new Event('keydown'));
  const feed = new BridgeCues(), scene = { blasts: [] };
  const incoming = { kind: eWeaponSignal.Flash, pos: { x: 0, y: 0 }, time: 2, own: null, damaged: false, defended: true } as const;
  for (let repaint = 0; repaint < 2; repaint++) {
    play(feed.Read(scene, 1, [{ ...incoming, sequence: 1 }, { ...incoming, sequence: 2 }], []));
  }
  play(feed.Read(scene, 1, [{ ...incoming, sequence: 3, defended: false }], []));
  expect(notes.map(n => n[0])).toEqual([742, 994]);
  expect(starts).toHaveLength(0);
  play(feed.Read(scene, 1, [{ ...incoming, sequence: 4, own: { weapon: 2, result: eRoundEnd.Intercepted } }], []));
  expect(notes.map(n => n[0])).toEqual([742, 994, 566, 412]);
});

test.each([false, true])('two paid bridges play two openings, one kill and one loss (reverse %s)', reverse => {
  const { player, raider, escort, world } = twinDefence(reverse);
  const listeners = [player, raider, escort].map(ship => {
    const sound = fixture();
    sound.doc.dispatchEvent(new Event('keydown'));
    const feed = new BridgeCues();
    const flashes: number[] = [];
    function update() {
      const cues = feed.Read(world, ship.id, ship.WeaponSignals, []);
      flashes.push(...cues.flashes.map(f => f.time));
      sound.play(cues);
    }
    return { sound, flashes, update };
  });
  for (let tick = 1; tick <= 3; tick++) {
    world.Step(1);
    for (const station of listeners) {
      station.update();
      station.update(); // repaint without a new interval
    }
  }
  expect(listeners.map(l => l.sound.starts.length)).toEqual([0, 1, 1]);
  expect(listeners.map(l => l.sound.notes.map(n => n[0]))).toEqual([[566, 412], [742, 994], []]);
  expect(listeners.map(l => l.flashes)).toEqual([[3], [3], [3]]);
  expect(world.intercepts).toHaveLength(1);
  expect([raider, escort].map(s => s.Pds.Capacity - s.Pds.Total)).toEqual([4, 4]);
});

test('SETTINGS switches the hits and the signals apart', () => {
  const { doc, switches, starts, notes, send, play } = fixture();
  doc.dispatchEvent(new Event('keydown'));
  switches.Toggle(eSoundGroup.Hits);
  send({ fire: true });
  expect(starts).toHaveLength(0);
  play.seeker(true);
  expect(notes).toHaveLength(2);
  switches.Toggle(eSoundGroup.Hits);
  switches.Toggle(eSoundGroup.Signals);
  play.scram(true);
  expect(notes).toHaveLength(2);
  send({ fire: true });
  expect(starts).toHaveLength(1);
});
