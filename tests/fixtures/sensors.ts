import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter, type Encounter } from '../../src/sim/ship/encounter';
import { createFlightState } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order, type SpaceShip } from '../../src/sim/ship/spaceShip';
import type { Signature } from '../../src/sim/sensors/signature';
import { searchSolidAngle, type Illumination } from '../../src/sim/sensors/radarEquation';
import { RADARS } from '../../src/sim/sensors/radarBlueprints';
import { hullRcs } from '../../src/sim/sensors/classifier';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { eSide } from '../../src/sim/ship/enums';
import { eObjectKind, eEmitterKind } from '../../src/sim/sensors/enums';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

/** Kestrel's cross-section in profile, m²: the reference target of the sensor tests. */
export const REFERENCE_RCS = hullRcs(KESTREL_BLUEPRINT);

/** The corvette search set's illumination at `power` × its average power, on a full frame. */
export const illumination = (power = 1, frame_s: number = SENSOR_TUNING.radar.scan_s): Illumination => ({
  power_W: power * RADARS.mr25.averagePower_kW * 1_000, solidAngle_sr: searchSolidAngle(RADARS.mr25), frame_s,
});

export const at = (id: number, x: number, y: number, extra: Partial<Signature> = {}): Signature => ({
  id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: Math.PI / 2, rcs: REFERENCE_RCS, aspectDependent: true, ir: 0,
  throttle: 0, radar: null, jammer: 0, drfm: null, ...extra,
});

/** A search radar on the air, as ESM hears it: the reference corvette set at `power`. */
export const searching = (power = 1): Partial<Signature> => ({
  radar: { power, channel: 0, ...illumination(power) },
  transmissions: [{ kind: eEmitterKind.Radar, power, params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

/** Shared unchanged scene for short channel checks and long nightly encounter replays. */
export function duel(seed = 9): { encounter: Encounter; player: SpaceShip; raider: SpaceShip; step: (seconds: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  const raiderFlight = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 6_000, y: 2_500 }, vel: { x: -0.5, y: 0 } };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, name: 'East Reach Raider' }, raiderFlight, { orders: () => [] });
  raider.transponder.on = false;
  const encounter = createEncounter(seed, [player, raider]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  return { encounter, player, raider, step, order: (o) => (player.controller as PlayerHelm).push(o) };
}
