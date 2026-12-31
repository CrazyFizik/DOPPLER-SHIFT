import { SensorTuning } from '../src/sim/sensors/SensorTuning';
import { radarHeard } from '../src/game/bridgeWarnings';
import { FleetReport } from '../src/sim/comms/FleetReport';
import { eFleetReport } from '../src/sim/comms/enums';
import { expect, test } from 'vitest';
import { applyUnitConsequences } from '../src/sim/ship/damage';
import { encounterTime } from '../src/sim/ship/encounter';
import { eEmitterKind, eFireControlMode, eTrackStatus } from '../src/sim/sensors/enums';
import { wrapAngle } from '../src/sim/vec';
import { shipView } from '../src/sim/ship/view';
import { eGuidanceMode } from '../src/sim/weapons/enums';
import { receivedRf } from '../src/sim/weapons/physics/seekerSignals';
import { duel, placedRound } from './fixtures/weapons';
import { wear } from './fixtures/faults';

function watch() {
  const { player, raider, encounter } = duel(500);
  const step = (seconds = 1) => { for (let i = 0; i < seconds; i++) encounter.Step(1); };
  const second = () => encounterTime(encounter);
  const view = () => shipView(player, null, second());
  const air = () => encounter.snapshot.find(s => s.id === player.id)!;
  const off = (blind = true) => {
    player.Cms.SetSwitchedOff(blind);
    applyUnitConsequences(player);
  };
  for (const [i, ship] of [player, raider].entries()) {
    ship.ApplyOrder({ kind: 'coast' });
    ship.helm.s.pos = { x: 500 * i, y: 0 };
    ship.helm.s.vel = { x: 0, y: 0 };
    ship.helm.s.heading = i * Math.PI;
    ship.ApplyOrder({ kind: 'radarRange', km: 1000 });
    ship.ApplyOrder({ kind: 'mti', on: false });
  }
  function acquire() {
    player.ApplyOrder({ kind: 'radar', on: true });
    raider.ApplyOrder({ kind: 'radar', on: true });
    for (let i = 0; i < 180; i++) {
      step();
      const row = view().tracks.find(t => t.pos && t.status === eTrackStatus.Confirmed);
      if (!row) continue;
      player.ApplyOrder({ kind: 'fireControl', on: true });
      player.ApplyOrder({ kind: 'lock', track: row.number });
      for (let j = 0; j < 90; j++) {
        step();
        if (player.Cms.FireControl.HasSolution && raider.rwr.lock) return row;
      }
      break;
    }
    throw new Error('Expected a held lock');
  }
  return { player, raider, encounter, acquire, second, step, off, view, air };
}

test('silent and standby sets stay silent through an outage, search in progress still costs stealth', () => {
  const { player, raider, off, step, air, view } = watch();
  player.ApplyOrder({ kind: 'fireControl', on: true });
  off();
  step();
  const signals = () => air().transmissions?.map(t => t.kind);
  expect(signals()).not.toContain(eEmitterKind.Radar);
  expect(signals()).not.toContain(eEmitterKind.FireControl);
  off(false);
  player.ApplyOrder({ kind: 'radar', on: true });
  step(15);
  expect(view().plots.length).toBeGreaterThan(0);
  off();
  const phase = player.sensors.radar.phase;
  raider.ApplyOrder({ kind: 'radar', on: true });
  step(25);
  expect(player.sensors.radar.phase).not.toBe(phase);
  expect(view().plots).toEqual([]);
  expect(view().radar).toMatchObject({ on: true, available: false });
  expect(view().rwr.radarSignal).toBe(false);
  expect(view().esmAvailable).toBe(false);
  expect(signals()).toContain(eEmitterKind.Radar);
  expect(raider.rwr.radarSignal).toBe(true);
  player.ApplyOrder({ kind: 'radar', on: false });
  step();
  expect(signals()).not.toContain(eEmitterKind.Radar);
  off(false);
  expect(view().plots).toEqual([]);
  expect(view().radar.on).toBe(false);
  step(5);
  expect(player.rwr.radarSignal).toBe(true);
  expect(view().plots).toEqual([]);
});

test('loss after the sensing pass clears warnings and pending orders, with no replay on recovery', () => {
  const { player, acquire, second, off, step, view } = watch();
  const row = acquire();
  player.ApplyOrder({ kind: 'salvo', track: row.number, reference: row.reference });
  player.ApplyOrder({ kind: 'launch', tube: 0, track: row.number, reference: row.reference });
  expect(player.Wcs.Launches).toHaveLength(1);
  expect(player.Wcs.Salvo).not.toBeNull();
  player.Cms.ReceiveWarnings(player.helm.s.pos, second(), true, [.1], [.2], [.3]);
  expect(player.rwr.seeker).toBe(true);
  const before = player.Bay.Total;
  const seen = second();
  off();
  expect(player.Cms.Looks).toEqual([]);
  expect(player.Cms.ReceiveWarnings(player.helm.s.pos, second(), true, [.1], [.2], [.3])).toEqual({});
  expect(view().rwr).toEqual({ radarSignal: false, lastRadarAt: null, lock: false, launch: false, seeker: false,
    launchReferences: [], lockReferences: [], lockBearings: [], launchBearings: [], seekerBearings: [] });
  expect(view().lock).toBeNull();
  expect(player.Wcs.Launches).toEqual([]);
  expect(player.Wcs.Salvo).toBeNull();
  expect(player.Cms.FireControl.HasSolution).toBe(false);
  player.ApplyOrder({ kind: 'launch', tube: 0, track: row.number, reference: row.reference });
  player.ApplyOrder({ kind: 'salvo', track: row.number, reference: row.reference });
  step(18);
  expect(player.sensors.contacts.Records.every(r => r.iff === undefined && r.lastUpdate <= seen)).toBe(true);
  expect(player.Cms.Looks).toEqual([]);
  expect(view().plots).toEqual([]);
  off(false);
  step(8);
  expect(player.Wcs.TotalLaunches).toBe(0);
  expect(player.Bay.Total).toBe(before);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Standby);
  expect(view().lock).toBeNull();
  expect(view().plots.length).toBeGreaterThan(0);
  expect(view().plots.every(p => p.age < 8)).toBe(true);
});

test('the residual beam rotates with the hull, exposes a receiver and gives no lock or guidance', () => {
  const { player, raider, acquire, off, step, air, view } = watch();
  acquire();
  player.ApplyOrder({ kind: 'radar', on: false });
  step();
  const beam = () => air().transmissions?.find(t => t.kind === eEmitterKind.FireControl);
  expect(beam()?.receiverId).toBe(raider.id);
  off();
  step();
  expect(view().radar.fireControlOn).toBe(true);
  expect(view().radar.fireControlAvailable).toBe(false);
  expect(beam()?.receiverId).toBeUndefined();
  expect(air().directedRadar).toBeUndefined();
  const bearing = beam()!.cone!.bearing;
  const original = air().heading;
  const point = { x: 500 * Math.cos(bearing), y: 500 * Math.sin(bearing) };
  expect(receivedRf(air(), raider.id, point)).toBeGreaterThan(0);
  expect(raider.rwr.lock || raider.rwr.launch).toBe(false);
  raider.helm.s.pos = { x: -200, y: 70 };
  player.helm.s.heading += Math.PI / 6;
  step();
  expect(wrapAngle(beam()!.cone!.bearing - bearing)).toBeCloseTo(wrapAngle(air().heading - original), 10);
  const residualOnly = { ...air(), transmissions: [beam()!] };
  expect(receivedRf(residualOnly, raider.id, point)).toBe(0);
  player.ApplyOrder({ kind: 'fireControl', on: false });
  step();
  expect(beam()).toBeUndefined();
  off(false);
  step();
  expect(beam()).toBeUndefined();
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Off);
});

test('failure of the transmitter removes the blind beam even if power comes back first', () => {
  const { player, acquire, step, off, air } = watch();
  acquire();
  off();
  step();
  expect(player.Cms.FireControl.HoldingBeam).toBe(true);
  player.Cms.FireControl.SetSwitchedOff(true);
  applyUnitConsequences(player);
  player.Cms.FireControl.SetSwitchedOff(false);
  step();
  expect(player.Cms.FireControl.HoldingBeam).toBe(false);
  expect(air().transmissions?.some(t => t.kind === eEmitterKind.FireControl)).toBe(false);
});

test('a powered magazine finishes service without a draw or a shot, and power loss also silences both aerials', () => {
  const { player, acquire, step, off, second, air } = watch();
  acquire();
  const group = player.Pds;
  expect(group.State.mounts.length).toBeGreaterThan(0);
  group.RestoreLoad({ mounts: group.State.mounts.map(() => ({ ammo_s: 0, reloadUntil: second() + 2 })), reserve_s: 5 });
  off();
  step(2);
  expect(group.Loaded).toBe(5);
  expect(player.Defend(second(), 1,
    () => { throw new Error('Blind fire'); })).toEqual([]);
  expect(group.Loaded).toBe(5);
  player.units.energy.powerPlant.SetSwitchedOff(true);
  applyUnitConsequences(player);
  step();
  expect(air().transmissions?.filter(t => t.kind === eEmitterKind.Radar || t.kind === eEmitterKind.FireControl)).toEqual([]);
  expect(player.Cms.FireControl.HoldingBeam).toBe(false);
});

test.each(['sarh', 'dual'] as const)('an outage cuts %s illumination and CMD packets while ARM still hears the other ship', family => {
  const { player, raider, encounter, acquire, step, off, second } = watch();
  const row = acquire();
  const origin = { x: 15, y: 0 };
  const aim = { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: second() };
  const [cmd, sarh, arm] = (['cmd', family, 'arm'] as const).map((type, i) =>
    placedRound(encounter, player.id, origin, 1, { type, trackNumber: row.number, launchNumber: i + 1, aim }));
  step();
  const last = second();
  expect(cmd.LastShipUpdate).toBe(last);
  expect(sarh.LastShipUpdate).toBeNull();
  expect(sarh.mode).toBe(eGuidanceMode.SemiActive);
  expect(player.Cms.FireControl.HasSolution).toBe(true);
  expect(sarh.homing).toBe(raider.id);
  expect(sarh.SourceTime).toBe(last);
  off();
  step(3);
  expect(cmd.mode).toBeNull();
  expect(cmd.LastShipUpdate).toBe(last);
  expect(sarh.LastShipUpdate).toBeNull();
  expect(sarh.mode).toBe(family === 'dual' ? eGuidanceMode.Active : eGuidanceMode.SemiActive);
  if (family === 'sarh') expect(sarh.homing).toBeNull();
  expect(arm.LastShipUpdate).toBeNull();
  expect(arm.homing).toBe(raider.id);
  expect(arm.SourceTime).toBeGreaterThan(last);
  off(false);
  step(10);
  expect(cmd.LastShipUpdate).toBeGreaterThan(last);
  expect(sarh.LastShipUpdate).toBeNull();
});

test('fleet positions received during an outage stay in COM but cannot seed a fix at restart', () => {
  const { player, step, off, second } = watch();
  const receiver = player.units.avionics.comms;
  const report = () => receiver.Receive(new FleetReport(eFleetReport.Maneuver, 404,
    second(), { x: 300, y: 20 }, { x: 2, y: 0 }, null));
  const point = () => player.sensors.contacts.RecordByKey(404);
  off();
  step(2);
  report();
  step(2);
  expect(receiver.Heard.get(404)?.Time).toBe(2);
  expect(point()).toBeUndefined();
  off(false);
  step(2);
  expect(point()).toBeUndefined();
  report();
  step();
  expect(point()?.lastRange).toBe(6);
});

test('a degraded CMS still observes and guides, a total failure never disables manual countermeasures or SOS', () => {
  const { player, acquire, step, view } = watch();
  acquire();
  wear(player.Cms);
  applyUnitConsequences(player);
  step();
  expect(view().cmsAvailable).toBe(true);
  expect(player.Cms.IdentificationRate).toBeGreaterThan(0);
  expect(player.Cms.IdentificationRate).toBeLessThan(1);
  expect(player.Cms.FireControl.HasSolution).toBe(true);
  const before = player.Cmee.Packs;
  player.Cms.ApplyFault(150);
  applyUnitConsequences(player);
  player.ApplyOrder({ kind: 'chaff' });
  player.ApplyOrder({ kind: 'sos' });
  step(2);
  expect(player.Cmee.Packs).toBe(before - 1);
  expect(player.beacon.On).toBe(true);
  expect(view().cmsAvailable).toBe(false);
  expect(player.Cms.FireControl.HasSolution).toBe(false);
});

test.each([1, 1 / 60])('SIGNAL remembers a recent emission without supplying a fresh look (dt=%s)', dt => {
  const { player, raider, encounter, view, off, step } = watch();
  raider.ApplyOrder({ kind: 'radar', on: true });
  step();
  expect(view().rwr.radarSignal).toBe(true);
  const heard = () => player.Cms.Looks.some(l => l.Detected && l.Source === raider.id
    && l.Plot && 'emitter' in l.Plot && l.Plot.emitter === eEmitterKind.Radar);
  expect(heard()).toBe(true);
  raider.ApplyOrder({ kind: 'radar', on: false });
  const advance = (duration: number) => {
    for (let i = 0; i < Math.round(duration / dt); i++) encounter.Step(dt);
  };
  advance(2);
  expect(heard()).toBe(false);
  expect(view().rwr).toMatchObject({ radarSignal: false, lastRadarAt: 1, lock: false, launch: false, seeker: false });
  expect(radarHeard(view())).toBe(true);
  const branch = encounter.Clone(() => ({ orders: () => [] }));
  expect(radarHeard(shipView(branch.FindShip(player.id)!))).toBe(true);
  advance(SensorTuning.esm.signalHold_s - 3);
  expect(radarHeard(view())).toBe(true);
  advance(1);
  expect(radarHeard(view())).toBe(false);
  raider.ApplyOrder({ kind: 'radar', on: true });
  step();
  expect(view().rwr.radarSignal).toBe(true);
  off();
  expect(view().rwr.radarSignal).toBe(false);
  expect(radarHeard(view())).toBe(false);
  raider.ApplyOrder({ kind: 'radar', on: false });
  off(false);
  step();
  expect(view().rwr.radarSignal).toBe(false);
});
