import { prepareContact } from './sensors';
import { SIM_DT } from '../../src/sim/clock';
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../src/sim/blueprints';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { RadarBlueprints, type FireControlMark } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { eSide } from '../../src/sim/ship/enums';
import { eRangeSensor } from '../../src/sim/sensors/enums';



/** A corvette whose radar set carries the given fire-control mark. */
export function blueprint(mark: FireControlMark): ShipBlueprint {
  return { ...KESTREL_BLUEPRINT, radar: { ...KESTREL_BLUEPRINT.radar, fireControl: RadarBlueprints.FireControl[mark] } };
}

/**
 * A locker at the origin and a target `range` km east of it; the locker holds a confirmed ranged
 * track of the target, its fire control on, and orders a LOCK. One encounter tick later the
 * target's radar warning receiver has listened.
 */
export function lockAt(range: number, mark: FireControlMark = 'fcr200Ku', targetEsm = true) {
  const locker = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: blueprint(mark) }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  locker.helm.s = { ...locker.helm.s, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
  target.helm.s = { ...target.helm.s, pos: { x: range, y: 0 }, vel: { x: 0, y: 0 } };
  if (!targetEsm) target.units.avionics.esm.SetSwitchedOff(true);
  // The track is written straight into the picture. A live heat bearing on the same hull would open
  // a second contact beside it: the fixture is about fire control, so the locker's IRST is off.
  locker.units.avionics.irst.SetSwitchedOff(true);
  for (const time of [-120, -60, 0]) {
    prepareContact(locker, {
      kind: eRangeSensor.Radar, objectId: target.id, pos: { x: range, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
      range, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }, time);
  }
  const number = locker.sensors.contacts.Records.find((track) => track.key === target.id)!.number;
  applyOrder(locker, { kind: 'fireControl', on: true });
  applyOrder(locker, { kind: 'lock', track: number });
  const encounter = createEncounter(3, [locker, target]);
  stepEncounter(encounter, SIM_DT);
  return { locker, target, encounter, number };
}
