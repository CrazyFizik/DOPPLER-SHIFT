/**
 * Fleet reports: the terminal reports only on events, at
 * most once every `minInterval_s`; each report is a burst; the net delivers it to
 * the sender's net within the link budget; the command station hears its captains the same way.
 */
import { expect, test } from 'vitest';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { CommsNet } from '../../src/sim/comms/CommsNet';
import type { ReportInputs } from '../../src/sim/comms/CommsTerminal';
import { eFleetReport } from '../../src/sim/comms/enums';
import { FleetCommand } from '../../src/sim/ai/fleetCommand';
import { Emission } from '../../src/sim/sensors/signals/Emission';
import { eEmitterKind } from '../../src/sim/sensors/enums';
import { eSide } from '../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../../src/sim/ship/spaceShip';
import { allUnits } from '../../src/sim/ship/units';

function ship(id: number, side: eSide, x_km: number): SpaceShip {
  const created = createSpaceShip(id, { side, hullNumber: id + 10, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  created.helm.s.pos = { x: x_km, y: 0 };
  return created;
}

function inputs(of: SpaceShip, change: Partial<ReportInputs> = {}): ReportInputs {
  return {
    Id: of.id, Pos: of.helm.s.pos, Vel: of.helm.s.vel, Thrusting: false, Lock: null, Tracks: [{ number: 7, pos: { x: 900, y: 50 } }], Launches: 0,
    Units: allUnits(of.units), ...change,
  };
}

const destroyTerminal = (of: SpaceShip): void => { of.units.avionics.comms.Destroy(); };

test('a drifting ship that does nothing sends nothing', () => {
  const sender = ship(1, eSide.Blue, 0);
  const terminal = sender.units.avionics.comms;
  for (let time = 0; time <= 60; time++) {
    terminal.Report(inputs(sender), time);
    expect(terminal.Outgoing).toBeNull();
  }
});

test('events report at most once every 12 s, the most important waiting one first, and a report is a burst', () => {
  const sender = ship(1, eSide.Blue, 0);
  const terminal = sender.units.avionics.comms;
  expect(terminal.Model.minInterval_s).toBe(12);
  terminal.Report(inputs(sender), 0);
  terminal.Report(inputs(sender, { Thrusting: true }), 4);
  expect(terminal.Outgoing?.Kind).toBe(eFleetReport.Maneuver);
  // Inside the interval events wait: LOCK, then a launch; the launch goes first at 16 s.
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7 }), 5);
  expect(terminal.Outgoing).toBeNull();
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7, Launches: 1 }), 6);
  expect(terminal.Outgoing).toBeNull();
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7, Launches: 1 }), 15);
  expect(terminal.Outgoing).toBeNull();
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7, Launches: 1 }), 16);
  expect(terminal.Outgoing?.Kind).toBe(eFleetReport.Launch);
  expect(terminal.Transmissions(17, Emission.Fingerprint('test', eEmitterKind.Datalink)).map((burst) => burst.kind)).toEqual([eEmitterKind.Datalink]);
  // Nothing else waits: silence until the next event.
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7, Launches: 1 }), 40);
  expect(terminal.Outgoing).toBeNull();
  sender.units.hull.structure.SetIntegrityFraction(0.5);
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7, Launches: 1 }), 41);
  expect(terminal.Outgoing?.Kind).toBe(eFleetReport.Status);
  // A new LOCK reports the contact's position.
  terminal.Report(inputs(sender, { Thrusting: true, Lock: null, Launches: 1 }), 42);
  terminal.Report(inputs(sender, { Thrusting: true, Lock: 7, Launches: 1 }), 53);
  expect(terminal.Outgoing?.Kind).toBe(eFleetReport.Illuminate);
  expect(terminal.Outgoing?.Subject).toEqual({ x: 900, y: 50 });
});

test('the net delivers a report to allies within the reach whose terminals work, and to no one else', () => {
  const sender = ship(1, eSide.Blue, 0);
  const near = ship(2, eSide.Blue, 10_000);
  const far = ship(3, eSide.Blue, 40_000);
  const enemy = ship(4, eSide.Red, 1_000);
  const deaf = ship(5, eSide.Blue, 2_000);
  destroyTerminal(deaf);
  sender.units.avionics.comms.Report(inputs(sender), 29);
  sender.units.avionics.comms.Report(inputs(sender, { Thrusting: true }), 30);
  CommsNet.Exchange([sender, near, far, enemy, deaf]);
  expect(near.units.avionics.comms.Heard.get(1)?.Time).toBe(30);
  expect(near.units.avionics.comms.Heard.get(1)?.Age(42)).toBe(12);
  expect(far.units.avionics.comms.Heard.size).toBe(0);
  expect(enemy.units.avionics.comms.Heard.size).toBe(0);
  expect(deaf.units.avionics.comms.Heard.size).toBe(0);
  const mute = ship(6, eSide.Blue, 0);
  destroyTerminal(mute);
  mute.units.avionics.comms.Report(inputs(mute), 29);
  mute.units.avionics.comms.Report(inputs(mute, { Thrusting: true }), 30);
  expect(mute.units.avionics.comms.Outgoing).toBeNull();
});

test('in an encounter, coasting allies stay silent, and a manoeuvre is heard and extrapolates', async () => {
  const { createEncounter, emptyEnvironment, stepEncounter } = await import('../../src/sim/ship/encounter');
  const { applyOrder } = await import('../../src/sim/ship/spaceShip');
  const { setFlightStep } = await import('../../src/sim/ship/flightState');
  const a = ship(1, eSide.Blue, 0);
  const b = ship(2, eSide.Blue, 5_000);
  for (const each of [a, b]) {
    setFlightStep(each.helm, 1);
    applyOrder(each, { kind: 'coast' });
  }
  const encounter = createEncounter(3, [a, b], emptyEnvironment());
  for (let t = 0; t < 20; t++) stepEncounter(encounter, 1);
  expect(a.units.avionics.comms.Heard.size).toBe(0);
  b.units.avionics.comms.Report(inputs(b, { Thrusting: true }), 20);
  CommsNet.Exchange([a, b]);
  const report = a.units.avionics.comms.Heard.get(b.id)!;
  expect(report.Kind).toBe(eFleetReport.Maneuver);
  expect(report.Extrapolated(30).x).toBeCloseTo(b.helm.s.pos.x + 10 * b.helm.s.vel.x, 6);
});

test('the command station hears a captain within its larger reach only', () => {
  const command = new FleetCommand(eSide.Blue, { x: 0, y: 0 }, () => 0.5);
  expect(command.hears(ship(1, eSide.Blue, 250_000))).toBe(true);
  expect(command.hears(ship(2, eSide.Blue, 350_000))).toBe(false);
  const deaf = ship(3, eSide.Blue, 1_000);
  destroyTerminal(deaf);
  expect(command.hears(deaf)).toBe(false);
});
