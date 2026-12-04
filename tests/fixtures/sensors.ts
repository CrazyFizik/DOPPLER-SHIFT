import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter, type Encounter } from '../../src/sim/ship/encounter';
import { createFlightState } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order, type SpaceShip } from '../../src/sim/ship/spaceShip';
import type { Signature } from '../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { eSide } from '../../src/sim/ship/enums';
import { eObjectKind, eEmitterKind } from '../../src/sim/sensors/enums';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

export const at = (id: number, x: number, y: number, extra: Partial<Signature> = {}): Signature => ({
  id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: Math.PI / 2, rcs: 1, aspectDependent: true, ir: 0,
  throttle: 0, radar: null, jammer: 0, drfm: null, ...extra,
});

/** A search radar on the air, as ESM hears it: the reference corvette set at `power`. */
export const searching = (power = 1): Partial<Signature> => ({
  radar: { power, channel: 0, frame_s: SENSOR_TUNING.radar.scan_s },
  transmissions: [{ kind: eEmitterKind.Radar, power, params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

/** Shared unchanged scene for short channel checks and long nightly encounter replays. */
export function duel(seed = 9): { encounter: Encounter; player: SpaceShip; raider: SpaceShip; step: (seconds: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  const raiderFlight = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 12_000, y: 5_000 }, vel: { x: -0.5, y: 0 } };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, name: 'East Reach Raider' }, raiderFlight, { orders: () => [] });
  raider.transponder.on = false;
  const encounter = createEncounter(seed, [player, raider]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  return { encounter, player, raider, step, order: (o) => (player.controller as PlayerHelm).push(o) };
}
