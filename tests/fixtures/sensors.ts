import type { ICmsPicture } from '../../src/sim/sensors/picture/ICmsPicture';
import { ContactCalls } from '../../src/sim/sensors/picture/ContactCalls';
import { vi } from 'vitest';
import { contact } from './hunter';
import type { ContactRecord } from '../../src/sim/sensors/picture/ContactRecord';
import type { IRadarPlot } from '../../src/sim/sensors/radar/RadarEcho';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter, type Encounter } from '../../src/sim/ship/encounter';
import { createFlightState } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order, type SpaceShip } from '../../src/sim/ship/spaceShip';
import { type ISignature, Signature } from '../../src/sim/sensors/signals/Signature';
import { RadarEquation, type IIllumination } from '../../src/sim/sensors/radar/RadarEquation';
import { RadarBlueprints } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { eSide } from '../../src/sim/ship/enums';
import { eObjectKind, eEmitterKind } from '../../src/sim/sensors/enums';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

/** Kestrel's cross-section in profile, m²: the reference target of the sensor tests. */
export const REFERENCE_RCS = Signature.HullRcs(KESTREL_BLUEPRINT);

/** The corvette search set's illumination at `power` × its average power, on a full frame. */
export const illumination = (power = 1, frame_s: number = SensorTuning.radar.scan_s): IIllumination => ({
  power_W: power * RadarBlueprints.Search.nsr400L.averagePower_kW * 1_000, solidAngle_sr: RadarEquation.SearchSolidAngle(RadarBlueprints.Search.nsr400L), frame_s,
  band_GHz: RadarBlueprints.Search.nsr400L.emission.band_GHz,
});

export const at = (id: number, x: number, y: number, extra: Partial<ISignature> = {}): ISignature => ({
  id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: Math.PI / 2, rcs: REFERENCE_RCS, aspectDependent: true, ir: 0,
  throttle: 0, radar: null, jammer: 0, drfm: null, ...extra,
});

/** A search radar on the air, as ESM hears it: the reference corvette set at `power`. */
export const searching = (power = 1): Partial<ISignature> => ({
  radar: { power, channel: 0, ...illumination(power) },
  transmissions: [{ kind: eEmitterKind.Radar, power, params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

/** Shared unchanged scene for short channel checks and long nightly encounter replays. */
export function duel(seed = 9): { encounter: Encounter; player: SpaceShip; raider: SpaceShip; step: (seconds: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  const raiderFlight = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 6_000, y: 2_500 }, vel: { x: -0.5, y: 0 } };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, name: 'East Reach Raider' }, raiderFlight, { orders: () => [] });
  raider.transponder.Switch(false);
  const encounter = createEncounter(seed, [player, raider]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  return { encounter, player, raider, step, order: (o) => (player.controller as PlayerHelm).push(o) };
}

/** Consumer fixtures can supply published records without adding test state to a ship. */
const prepared = new WeakMap<SpaceShip, { tracks: ContactRecord[] }>();

/** The ship's picture as its CMS drives it, whichever core it runs. */
export function cmsPicture(ship: SpaceShip): ICmsPicture {
  return ship.sensors.contacts as ICmsPicture;
}

export function bridgeFixture(ship: SpaceShip): { tracks: ContactRecord[] } {
  const existing = prepared.get(ship);
  if (existing) return existing;
  const picture = cmsPicture(ship);
  const data: { tracks: ContactRecord[] } = { tracks: [] };
  prepared.set(ship, data);
  const live = () => picture.Tracks.filter(item => item.Number > 0).map(item => item.Record);
  const byNumber = picture.RecordByNumber.bind(picture);
  const byKey = picture.RecordByKey.bind(picture);
  const retain = picture.Retain.bind(picture);
  vi.spyOn(picture, 'Records', 'get').mockImplementation(() => [...live(), ...data.tracks]);
  vi.spyOn(picture, 'RecordByNumber').mockImplementation(number => byNumber(number) ?? data.tracks.find(t => t.number === number));
  vi.spyOn(picture, 'RecordByKey').mockImplementation(key => byKey(key) ?? data.tracks.find(t => t.key === key));
  vi.spyOn(picture, 'Retain').mockImplementation(keep => {
    retain(keep);
    data.tracks = data.tracks.filter(keep);
  });
  return data;
}

// Change a downstream fixture without opening production geometry for writes.
export function setFixtureEstimate(record: ContactRecord, values: Partial<Pick<ContactRecord,
  'pos' | 'vel' | 'uncertainty' | 'gateError' | 'velocityVariance' | 'publishedAt' | 'lastRange' | 'lastUpdate'>>): void {
  Object.assign(record, values);
}

/** Unit tests with synthetic tracks and no sensing pass can supply the receiver's answer explicitly.
 * Real designation, reach, power, and the launch channel are still checked. */
export function preparedSolution(ship: SpaceShip): void {
  vi.spyOn(ship.units.avionics.fireControl, 'HasSolution', 'get').mockReturnValue(true);
}

/** An already established record for tests of the downstream UI. No second estimate or lifecycle. */
export function prepareContact(ship: SpaceShip, plot: IRadarPlot, time: number): void {
  const data = bridgeFixture(ship);
  const previous = data.tracks.find(t => t.key === plot.objectId);
  const uncertainty = Math.hypot(plot.errAlong, plot.errCross);
  const record = contact(previous?.number ?? data.tracks.length + 1, {
    key: plot.objectId!, createdAt: previous?.createdAt ?? time, lastRange: time, lastUpdate: time,
    pos: { ...plot.pos }, origin: { ...ship.helm.s.pos }, errAlong: plot.errAlong, errCross: plot.errCross,
    bearing: plot.bearing, radial: plot.radial ?? 0, uncertainty, gateError: uncertainty,
    calls: previous?.calls, snr: plot.snr, updates: (previous?.updates ?? 0) + 1,
  });
  if (!previous) {
    record.calls = new ContactCalls();
    record.calls.Update(record, ship.identity.side, ship.helm.s.pos, time, new Map(), ship.id);
  }
  if (previous) Object.assign(previous, record);
  else data.tracks.push(record);
}
