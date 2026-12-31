import { direction } from './fixtures/guidance';
import { expect, test } from 'vitest';
import { eTubeSize } from '../src/sim/ship/enums';
import { eFixSource, eGuidanceMode, eGuidanceState } from '../src/sim/weapons/enums';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import type { GuidanceUpdate } from '../src/sim/weapons/guidance/GuidanceMessages';

const pos = { x: 0, y: 0 }, vel = { x: 0, y: 0 };
const clear = { signatures: [], beam: null };
const empty = { ships: [], objects: [] };
const noDraw = (): never => { throw new Error('Unexpected random draw'); };
const cue = { pos: { x: 8000, y: 0 }, vel, time: 1 };
const launch = { pos, vel, ownerId: 1, trackNumber: 61, launchNumber: 2, launched: 1, aim: cue, size: eTubeSize.Standard };
const packet: GuidanceUpdate = { ownerId: 1, roundId: 4, trackNumber: 61, time: 2, observedAt: 1.5, rangedAt: 1.5, rangeHeld: true, pos: { x: 10, y: 20 }, vel };

test('a command round has a link and no local seeker even when flying through a scene', () => {
  const round = Torpedo.Launch(4, { ...launch, type: 'cmd' });
  expect(round.HasSeeker).toBe(false);
  expect(round.Linked).toBe(true);
  round.AdvanceFlight(2, 1);
  round.Update(2, 1, { ...clear, update: packet }, empty, noDraw);
  expect(round.mode).toBe(eGuidanceMode.Command);
  expect(round.LastSource).toBe(eFixSource.Ship);
  expect(round.SourceTime).toBe(1.5);
  expect(round.LastShipUpdate).toBe(2);
  expect(round.homing).toBeNull();
  expect(round.aim.pos).toEqual(packet.pos);
  const saved = round.aim;
  for (const time of [3, 4]) {
    round.AdvanceFlight(time, 1);
    round.Update(time, 1, { ...clear, update: time === 3 ? packet : null }, empty, noDraw);
    expect(round.mode).toBeNull();
    expect(round.aim).toBe(saved);
    expect(round.LastShipUpdate).toBe(2);
  }
});

test.each([{ ownerId: 2 }, { trackNumber: 12 }, { roundId: 8 }, { time: 1 }, { observedAt: 3 },
  { rangedAt: null, rangeHeld: true }, { rangedAt: 1.75 }, { rangedAt: NaN }, { rangedAt: Infinity }, { vel: { x: Infinity, y: 0 } }])(
  'a mismatched packet cannot refresh a flight %o', patch => {
    for (const type of ['cmd', 'sarh'] as const) {
      const round = Torpedo.Launch(4, { ...launch, type, aim: type === 'cmd' ? cue : direction(0, 1) });
      round.AdvanceFlight(2, 1);
      round.Update(2, 1, { ...clear, update: { ...packet, ...patch } }, empty, noDraw);
      expect(round.LastShipUpdate).toBeNull();
      expect(round.LastSource).toBe(eFixSource.Cue);
      expect(round.aim.time).toBe(1);
      expect(round.homing).toBeNull();
    }
  });

test('an ARM carries an autonomous receiver and has no ship update path', () => {
  const round = Torpedo.Launch(4, { ...launch, type: 'arm', aim: direction(0, 1) });
  expect(round.HasSeeker).toBe(true);
  expect(round.Linked).toBe(false);
  round.AdvanceFlight(2, 1);
  round.Update(2, 1, { ...clear, update: packet }, empty, noDraw);
  expect(round.aim).toEqual(direction(0, 1));
  expect(round.LastShipUpdate).toBeNull();
});

const relay = { ownerId: 1, roundId: 4, trackNumber: 61, time: 2, observedAt: 1.5, angle: 0.25 };

test.each([packet, { ...relay, pos: cue.pos }, { ...relay, vel }, { ...relay, angle: NaN },
  { ...relay, rangedAt: 1 }, { ...relay, rangeHeld: true }])(
  'a directional link rejects a point or mixed evidence %o', payload => {
    const round = Torpedo.Launch(4, { ...launch, type: 'sarh', aim: direction(0, 1) });
    round.AdvanceFlight(2, 1);
    round.Update(2, 1, { ...clear, update: payload as GuidanceUpdate }, empty, noDraw);
    expect(round.LastShipUpdate).toBeNull();
    expect(round.aim).toEqual(direction(0, 1));
  });

test('a direction cannot refresh CMD or overwrite its point', () => {
  const round = Torpedo.Launch(4, { ...launch, type: 'cmd' });
  round.AdvanceFlight(2, 1);
  round.Update(2, 1, { ...clear, update: relay }, empty, noDraw);
  expect(round.LastShipUpdate).toBeNull();
  expect(round.aim).toEqual(cue);
});

test.each([1, 1 / 60])('ship bearing survives a gap and save but never follows number reuse, dt %f', dt => {
  let round = Torpedo.Launch(4, { ...launch, type: 'sarh', aim: direction(0, 1), trackReference: 34 });
  const sample = (i: number, reference: number | null, angle: number, observedAt = 1 + i * dt) => {
    const time = 1 + i * dt;
    const update = reference === null ? null : { ...relay, time, angle, observedAt, trackReference: reference };
    round.AdvanceFlight(time, dt);
    round.Update(time, dt, { ...clear, update }, empty, noDraw);
  };
  sample(0, 34, 0.25);
  sample(1, null, 0);
  const state = round.Snapshot();
  expect(state.aim).toStrictEqual(direction(0.25, 1));
  expect(state.guidanceState).toBe(eGuidanceState.Memory);
  for (const field of ['openingRange_km', 'rangedAt', 'rangeHeld', 'passed']) expect(state).not.toHaveProperty(field);
  round = Torpedo.Restore(structuredClone(state));
  sample(2, 35, -0.75);
  expect(round.aim).toStrictEqual(state.aim);
  expect(round.LastShipUpdate).toBe(1);
  expect(round.trackReference).toBe(34);
  // A repeated projection refreshes the radio clock but cannot redirect a lost fix.
  sample(3, 34, 0.75, 1);
  expect(round.GuidanceState).toBe(eGuidanceState.Memory);
  expect(round.LastShipUpdate).toBe(1 + 3 * dt);
  expect(round.aim).toStrictEqual(state.aim);
  sample(4, 34, -0.25);
  expect(round.aim).toStrictEqual(direction(-0.25, 1 + 4 * dt));
  expect(round.GuidanceState).toBe(eGuidanceState.Track);
  expect(round.LastSource).toBe(eFixSource.Ship);
});

test.each(['arm', 'sarh'] as const)('%s refuses to reconstruct a line from an old point and the current round position', type => {
  const round = Torpedo.Launch(4, { ...launch, type, aim: direction(0, 1) });
  expect(() => Torpedo.Launch(4, { ...launch, type })).toThrow(/bearing/);
  expect(() => Torpedo.Restore({ ...round.Snapshot(), aim: cue })).toThrow(/bearing/);
});
