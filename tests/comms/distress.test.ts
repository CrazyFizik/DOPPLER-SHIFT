/**
 * The SOS beacon on the shared distress channel: battery-backed
 * and apart from the terminal, it repeats an open call that any working terminal decodes within the
 * link budget, whatever its net; each side's station hears it within the station's reach.
 */
import { expect, test } from 'vitest';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { BandPlan } from '../../src/sim/comms/BandPlan';
import { CommsNet } from '../../src/sim/comms/CommsNet';
import { LinkBudget } from '../../src/sim/comms/LinkBudget';
import { FleetCommand } from '../../src/sim/ai/fleetCommand';
import { Emission } from '../../src/sim/sensors/signals/Emission';
import { eEmitterKind } from '../../src/sim/sensors/enums';
import { eSide } from '../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../../src/sim/ship/spaceShip';

function ship(id: number, side: eSide, x_km: number): SpaceShip {
  const created = createSpaceShip(id, { side, hullNumber: id + 10, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  created.helm.s.pos = { x: x_km, y: 0 };
  return created;
}

const call = (caller: SpaceShip, time: number): void => caller.beacon.Call(caller.id, caller.helm.s.pos, caller.helm.s.vel, 'FS 11', time);

test('the beacon repeats its call while on, without the terminal or power, and stops when switched off', () => {
  const caller = ship(1, eSide.Blue, 0);
  caller.units.avionics.comms.Destroy();
  caller.units.avionics.comms.powered = false;
  const times: number[] = [];
  caller.beacon.Switch(true);
  for (let time = 0; time <= 30; time++) {
    if (time === 25) caller.beacon.Switch(false);
    call(caller, time);
    if (caller.beacon.Outgoing) times.push(time);
  }
  expect(BandPlan.Beacon.repeat_s).toBe(12);
  expect(times).toEqual([0, 12, 24]);
});

test('any working terminal within the beacon\'s reach decodes the call, whatever its net', () => {
  const reach = LinkBudget.Reach_km(BandPlan.Beacon, BandPlan.Distress_GHz, 0, 500);
  expect(reach).toBeGreaterThan(80_000);
  expect(reach).toBeLessThan(90_000);
  const caller = ship(1, eSide.Red, 0);
  const enemy = ship(2, eSide.Blue, 70_000);
  const far = ship(3, eSide.Blue, 100_000);
  const deaf = ship(4, eSide.Blue, 1_000);
  deaf.units.avionics.comms.Destroy();
  caller.beacon.Switch(true);
  call(caller, 50);
  CommsNet.Exchange([caller, enemy, far, deaf]);
  expect(enemy.units.avionics.comms.Distress(50).map((received) => [received.From, received.Caller])).toEqual([[1, 'FS 11']]);
  expect(far.units.avionics.comms.Distress(50)).toEqual([]);
  expect(deaf.units.avionics.comms.Distress(50)).toEqual([]);
  // A call not renewed within one repeat period has lapsed.
  expect(enemy.units.avionics.comms.Distress(62)).toHaveLength(1);
  expect(enemy.units.avionics.comms.Distress(63)).toEqual([]);
});

test('a station hears the beacon within its larger reach only, and only while it calls', () => {
  const command = new FleetCommand(eSide.Red, { x: 0, y: 0 }, () => 0.5);
  const near = ship(1, eSide.Blue, 800_000);
  const far = ship(2, eSide.Blue, 900_000);
  expect(command.hearsDistress(near)).toBe(false);
  near.beacon.Switch(true);
  far.beacon.Switch(true);
  expect(command.hearsDistress(near)).toBe(true);
  expect(command.hearsDistress(far)).toBe(false);
});

test('ESM hears the call as a burst on the distress carrier in the next ESM look', () => {
  const caller = ship(1, eSide.Neutral, 0);
  const fingerprint = Emission.Fingerprint('test', eEmitterKind.Datalink);
  caller.beacon.Switch(true);
  call(caller, 10);
  expect(caller.beacon.Transmissions(10, fingerprint)).toEqual([]);
  const [burst] = caller.beacon.Transmissions(11, fingerprint);
  expect(burst.kind).toBe(eEmitterKind.Datalink);
  expect(Math.abs(burst.params.carrier_GHz / BandPlan.Distress_GHz - 1)).toBeLessThan(0.01);
  expect(caller.beacon.Transmissions(11.5, fingerprint)).toEqual([]);
});
