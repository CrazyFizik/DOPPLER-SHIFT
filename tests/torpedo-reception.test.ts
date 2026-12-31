import { direction } from './fixtures/guidance';
import { expect, test } from 'vitest';
import { eTubeSize } from '../src/sim/ship/enums';
import { eFixSource, eGuidanceMode, eGuidanceState, eTorpedoComponent } from '../src/sim/weapons/enums';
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

const relay = { ownerId: 1, roundId: 4, trackNumber: 61, time: 2, observedAt: 1.5, angle: 0.25 };

test.each([relay, { ...packet, angle: 0.25 }, { ...relay, pos: cue.pos }, { ...relay, vel }])(
  'a bearing or mixed packet cannot refresh CMD or overwrite its point %o', invalid => {
    const round = Torpedo.Launch(4, { ...launch, type: 'cmd' });
    round.AdvanceFlight(2, 1);
    round.Update(2, 1, { ...clear, update: invalid as unknown as GuidanceUpdate }, empty, noDraw);
    expect(round.LastShipUpdate).toBeNull();
    expect(round.aim).toEqual(cue);
  });

for (const dt of [1, 1 / 60]) {
  test.each(['arm', 'sarh', 'dual'] as const)('%s ignores addressed points and bearings from birth through restore, dt ' + dt, type => {
    let round = Torpedo.Launch(4, { ...launch, type, aim: direction(0, 1), trackReference: 34 });
    const reference = Torpedo.Restore(round.Snapshot());
    for (let i = 0; i < 4; i++) {
      const time = 1 + i * dt;
      const update = { ...(i % 2 === 0 ? relay : { ...packet, rangedAt: time }), time, observedAt: time, trackReference: 34 };
      for (const current of [round, reference]) {
        current.AdvanceFlight(time, dt);
        current.Update(time, dt, { ...clear, update: current === reference ? null : update as GuidanceUpdate }, empty, noDraw);
      }
      expect(round.Snapshot()).toStrictEqual(reference.Snapshot());
      expect(round.HasSeeker).toBe(true);
      expect(round.Linked).toBe(false);
      expect(round.LastShipUpdate).toBeNull();
      expect(round.LastSource).toBe(eFixSource.Cue);
      expect(round.GuidanceState).toBe(eGuidanceState.Search);
      expect(round.aim).toStrictEqual(direction(0, 1));
      for (const field of ['rangedAt', 'rangeHeld', 'passed']) expect(round.Snapshot()).not.toHaveProperty(field);
      if (i === 1) round = Torpedo.Restore(structuredClone(round.Snapshot()));
    }
  });
}

test.each(['sarh', 'dual'] as const)('a saved %s cannot restore a ship relay or its failed hardware', type => {
  const initial = Torpedo.Launch(4, { ...launch, type, aim: direction(0, 1) }).Snapshot();
  const stale = { ...initial, completedAt: 2, aim: direction(0.25, 2), lastSource: eFixSource.Ship,
    lastUpdate: 2, sourceTime: 2, held: true, guidanceState: eGuidanceState.Track };
  expect(() => Torpedo.Restore(stale)).toThrow(/command/i);
  const legacy = Torpedo.Restore({ ...stale, seekerAxis_rad: undefined,
    FailedComponents: [eTorpedoComponent.Link, eTorpedoComponent.Motor] });
  expect(legacy.FailedComponents).toEqual([eTorpedoComponent.Motor]);
  expect(legacy.LastShipUpdate).toBeNull();
  expect(legacy.LastSource).toBe(eFixSource.Cue);
  expect(legacy.GuidanceState).toBe(eGuidanceState.Search);
  expect(legacy.Snapshot().seekerAxis_rad).toBeCloseTo(0.25);
  expect(Torpedo.Restore(legacy.Snapshot()).Snapshot()).toEqual(legacy.Snapshot());
});

test.each(['arm', 'sarh', 'dual'] as const)('%s refuses to reconstruct a line from an old point and the current round position', type => {
  const round = Torpedo.Launch(4, { ...launch, type, aim: direction(0, 1) });
  expect(() => Torpedo.Launch(4, { ...launch, type })).toThrow(/bearing/);
  expect(() => Torpedo.Restore({ ...round.Snapshot(), aim: cue })).toThrow(/bearing/);
});
