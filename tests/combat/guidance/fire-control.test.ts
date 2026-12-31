import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { visibleSelection } from '../../../src/game/contactSelection';
import '../../fixtures/coldShips';
import { duel, FOUR_TUBES, sarhTubes, raiderTrack } from '../../fixtures/weapons';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order } from '../../../src/sim/ship/spaceShip';
import { SHIPS } from '../../../src/sim/blueprints';
import { eCategory, eObservationChannel } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { bridgeFixture } from '../../fixtures/sensors';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { applyOrder, fireControlEffectiveness } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';



test('SARH leaves only under the LOCK, and the target hears LAUNCH on the illuminator from the tube', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SensorTuning.radar.scan_s);
  const track = raiderTrack(player, raider);
  // No LOCK: no channel for a semi-active round, the tube stays loaded.
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(0);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(SIM_DT);
  expect(raider.rwr.lock).toBe(true);
  expect(raider.rwr.launch).toBe(false);
  step(CmsTuning.Run * RadarControls.LockInterval_s(player.sensors.radar) - SIM_DT);
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(encounter.torpedoes[0]).toMatchObject({ seekerOn: true, mode: eGuidanceMode.SemiActive });
  expect(raider.rwr.seeker).toBe(false);
  expect(raider.rwr.launch).toBe(true);
  const toPlayer = Math.atan2(player.helm.s.pos.y - raider.helm.s.pos.y, player.helm.s.pos.x - raider.helm.s.pos.x);
  expect(Math.abs(Math.atan2(Math.sin(raider.rwr.launchBearings[0] - toPlayer), Math.cos(raider.rwr.launchBearings[0] - toPlayer)))).toBeLessThan(1e-6);
  // The LOCK dropped: the illumination is gone with it.
  order({ kind: 'lock', track: null });
  order({ kind: 'fireControl', on: false });
  step(SIM_DT);
  expect(raider.rwr.launch).toBe(false);
});

test('fire control holds a track with search off, releases it when disarmed, and never restores a lost track', () => {
  const { player, raider, encounter, step, order } = duel();
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: false });
  order({ kind: 'radar', on: true });
  step(4 * SensorTuning.radar.scan_s);
  const number = raiderTrack(player, raider);
  const stage = () => shipView(player).tracks.find(t => t.number === number)!.searchStage;
  expect(stage()).toBeDefined();
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  step(SensorTuning.esm.update_s);
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: true });
  expect(raider.rwr).toMatchObject({ radarSignal: false, lock: false });
  order({ kind: 'lock', track: number });
  const track = player.sensors.contacts.Records.find((item) => item.number === number)!;
  const previousUpdate = track.lastUpdate;
  step(RadarControls.LockInterval_s(player.sensors.radar) + 1);
  expect(shipView(player).lock).toBe(number);
  expect(track.lastUpdate).toBeGreaterThan(previousUpdate);
  expect(stage()).toBeUndefined();
  expect(track.iff).toBeUndefined();
  expect(track.lastIff?.pennant).toBe('F72');
  expect(encounter.snapshot.find(signature => signature.id === player.id)?.radar).toBeNull();
  expect(raider.rwr).toMatchObject({ radarSignal: true, lock: true });
  order({ kind: 'radar', on: true });
  step(SIM_DT);
  order({ kind: 'radar', on: false });
  step(SIM_DT);
  expect(shipView(player).lock).toBe(number);
  order({ kind: 'radar', on: true });
  order({ kind: 'fireControl', on: false });
  step(SIM_DT);
  expect(shipView(player).radar).toMatchObject({ on: true, fireControlOn: false });
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'fireControl', on: true });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  expect(shipView(player).lock).toBe(number);
  // The contact goes (a cleared memory): the LOCK drops with it and is not restored.
  player.sensors.contacts.Retain((item) => item.number !== number);
  step(SIM_DT);
  expect(player.sensors.radar.lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
});

test('the fire-control radar is a unit of its own: it locks nothing beyond its range, and fails without the search radar', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  order({ kind: 'fireControl', on: true });
  step(4 * SensorTuning.radar.scan_s);
  const number = raiderTrack(player, raider);
  const track = player.sensors.contacts.Records.find((t) => t.number === number)!;
  const range = player.units.avionics.fireControl.spec.range_km;
  expect(range).toBeGreaterThan(0);
  expect(range).toBeLessThan(player.sensors.radar.spec.maxRange_km);
  // Within range it locks; the same track moved past the fire-control range does not.
  applyOrder(player, { kind: 'lock', track: number });
  expect(player.sensors.radar.lock).toBe(number);
  // A hand-built copy of it past the fire-control range.
  const own = player.helm.s.pos;
  const far = 99;
  bridgeFixture(player).tracks = [{ ...track, number: far, pos: { x: own.x + range * 1.1, y: own.y }, uncertainty: Math.SQRT2, gateError: Math.SQRT2, velocityVariance: 1e-4 }];
  applyOrder(player, { kind: 'lock', track: far });
  expect(player.sensors.radar.lock).toBeNull();
  // Each radar fails alone.
  player.units.avionics.radar.SetSwitchedOff(true);
  expect(fireControlEffectiveness(player)).toBeGreaterThan(0);
});

test('the beam follows the strongest echo in its gate and takes a semi-active round with it, and the LOCK stays where it was ordered', () => {
  // Nose-on to us a hull shows a third of its beam-on cross-section.
  const facing = (pos: { x: number; y: number }) => Math.atan2(-pos.y, -pos.x);
  const vel = { x: -0.2, y: 0.05 };
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: FOUR_TUBES }, new PlayerHelm());
  sarhTubes(player);
  const raiderFlight = createDefaultFlight(FOUR_TUBES);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 4_000, y: 1_000 }, vel, heading: facing({ x: 4_000, y: 1_000 }) };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: FOUR_TUBES }, raiderFlight, { orders: () => [] });
  // The passer runs on the raider's course 40 km beyond it: the search radar tells them apart, the LOCK's gate holds one.
  const beyond = (km: number) => ({ x: 4_000 * (1 + km / Math.hypot(4_000, 1_000)), y: 1_000 * (1 + km / Math.hypot(4_000, 1_000)) });
  const passerFlight = createDefaultFlight(FOUR_TUBES);
  passerFlight.s = { ...passerFlight.s, pos: beyond(40), vel, heading: facing(beyond(40)) + Math.PI / 2 };
  const passer = createSpaceShip(3, { side: eSide.Red, hullNumber: 73, blueprint: FOUR_TUBES }, passerFlight, { orders: () => [] });
  const encounter = createEncounter(5, [player, raider, passer]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  const order = (o: Order): void => (player.controller as PlayerHelm).push(o);
  order({ kind: 'radar', on: true });
  order({ kind: 'radarRange', km: 13_000 });
  step(4 * SensorTuning.radar.scan_s);
  const number = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: number });
  step(CmsTuning.Run * RadarControls.LockInterval_s(player.sensors.radar));
  order({ kind: 'launch', track: number, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  step(RadarControls.LockInterval_s(player.sensors.radar));
  expect(player.sensors.radar.illuminated).toBe(raider.id);
  // The beam-on passer slips into the gate just beyond the raider.
  const r = raider.helm.s.pos;
  const range = Math.hypot(r.x, r.y);
  const at = { x: r.x * (1 + 0.05 / range), y: r.y * (1 + 0.05 / range) };
  passer.helm.s = { ...passer.helm.s, pos: at, vel: { ...raider.helm.s.vel }, heading: facing(at) + Math.PI / 2 };
  // At once the beam lies on the brighter return: only the passer hears the LOCK.
  step(1);
  expect(player.sensors.radar.illuminated).toBe(passer.id);
  expect(passer.rwr.launch).toBe(true);
  expect(passer.rwr.lock).toBe(false);
  expect(raider.rwr.lock).toBe(false);
  // The two are one contact now. The passer draws away with the beam on it, and the bridge still names the raider.
  step(RadarControls.LockInterval_s(player.sensors.radar));
  const away = { x: raider.helm.s.vel.x + 0.02 * r.x / range, y: raider.helm.s.vel.y + 0.02 * r.y / range };
  passer.helm.s = { ...passer.helm.s, vel: away };
  step(2 * SensorTuning.radar.scan_s);
  expect(shipView(player).lock).toBe(number);
  expect(encounter.torpedoes[0].trackNumber).toBe(number);
  expect(player.units.avionics.fireControl.EchoTrack).toBe(player.sensors.contacts.RecordByKey(passer.id)?.number);
  expect(player.sensors.radar.illuminated).toBe(passer.id);
});

test('a repeater draws the beam, the captain keeps his target, and the source gets the warning', () =>
{
    const shooter = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 21, blueprint: SHIPS.sentinel }, new PlayerHelm());
    target.helm.s.pos = { x: 2451, y: 0 };
    target.helm.s.heading = 0;
    for (const ship of [shooter, target])
    {
        applyOrder(ship, { kind: 'radar', on: true });
        applyOrder(ship, { kind: 'transponder', on: false });
    }
    applyOrder(shooter, { kind: 'radarRange', km: 13_000 });
    applyOrder(shooter, { kind: 'fireControl', on: true });
    const encounter = createEncounter(7, [shooter, target]);
    const picture = shooter.sensors.contacts;
    for (let t = 1; t < 100; t++) stepEncounter(encounter, 1);
    const original = picture.RecordByKey(target.id)!;
    const selected = { kind: 'track' as const, number: original.number, reference: original.reference };
    applyOrder(shooter, { kind: 'lock', track: original.number });
    for (let t = 100; t <= 180; t++) stepEncounter(encounter, 1);
    applyOrder(shooter, { kind: 'launch', track: original.number, tube: 0 });
    applyOrder(target, { kind: 'drfm' });
    expect(original.category).toBe(eCategory.Vessel);
    let samples = 0;
    for (let t = 181; t <= 260; t++)
    {
        stepEncounter(encounter, 1);
        const hit = shooter.units.avionics.cms.Looks.find(look => look.Detected && look.Channel === eObservationChannel.FireControl);
        expect(visibleSelection(shipView(shooter, null, t), selected)).toEqual(selected);
        if (!hit || hit.Source === null || !target.ew.drfm.ghosts.some(ghost => ghost.key === hit.Source)) continue;
        samples++;
        // The bridge and the round still name the ship. The false image has no name of its own.
        expect(shooter.Cms.FireControl.LockedTrack).toBe(original.number);
        expect(encounter.torpedoes[0].trackNumber).toBe(original.number);
        const echo = picture.RecordByKey(hit.Source);
        expect(echo?.hull ?? echo?.claim ?? echo?.lastIff ?? echo?.iff ?? null).toBeNull();
        expect(echo?.sideSure).toBeFalsy();
        expect(shooter.sensors.radar.illuminated).toBe(target.id);
        expect(target.rwr.launch).toBe(true);
    }
    expect(samples).toBeGreaterThan(1);
});

test.each([1, 1 / 60])('retargeting the fire-control dish slews at slewRate_deg_s identically at dt=%s', (dt) =>
{
    const shooter = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const eastFlight = createDefaultFlight(SHIPS.burevestnik);
    eastFlight.s = { ...eastFlight.s, pos: { x: 4_000, y: 0 }, vel: { x: 0, y: 0 } };
    const westFlight = createDefaultFlight(SHIPS.burevestnik);
    westFlight.s = { ...westFlight.s, pos: { x: -4_000, y: 0 }, vel: { x: 0, y: 0 } };
    const east = createSpaceShip(2, { side: eSide.Red, hullNumber: 21 }, eastFlight, { orders: () => [] });
    const west = createSpaceShip(3, { side: eSide.Red, hullNumber: 22 }, westFlight, { orders: () => [] });
    const encounter = createEncounter(9, [shooter, east, west]);
    const advance = (seconds: number): void =>
    {
        for (let k = 0; k < Math.round(seconds / dt); k++) stepEncounter(encounter, dt);
    };
    applyOrder(shooter, { kind: 'radar', on: true });
    applyOrder(shooter, { kind: 'radarRange', km: 13_000 });
    applyOrder(shooter, { kind: 'fireControl', on: true });
    advance(4 * SensorTuning.radar.scan_s);
    const eastTrack = shooter.sensors.contacts.RecordByKey(east.id)!.number;
    const westTrack = shooter.sensors.contacts.RecordByKey(west.id)!.number;
    // Initial lock acquires east immediately and establishes the physical dish angle.
    applyOrder(shooter, { kind: 'lock', track: eastTrack });
    advance(1);
    expect(shooter.Cms.FireControl.OnTarget).toBe(true);
    expect(shooter.sensors.radar.illuminated).toBe(east.id);
    // Switch 180° to west: FCR-200Ku (30°/s) takes 6 s to slew with zero illumination or RWR warning before arrival.
    const slew_s = 180 / shooter.sensors.radar.spec.fireControl.slewRate_deg_s;
    expect(slew_s).toBe(6);
    applyOrder(shooter, { kind: 'lock', track: westTrack });
    for (let s = 1; s < slew_s; s++)
    {
        advance(1);
        expect(shooter.Cms.FireControl.OnTarget).toBe(false);
        expect(shooter.sensors.radar.illuminated).toBeNull();
        expect(west.rwr.lock).toBe(false);
    }
    advance(1);
    expect(shooter.Cms.FireControl.OnTarget).toBe(true);
    expect(shooter.sensors.radar.illuminated).toBe(west.id);
    expect(west.rwr.lock).toBe(true);
    // First full dwell completes one lock interval after arrival on target.
    advance(RadarControls.LockInterval_s(shooter.sensors.radar));
    expect(shooter.Cms.Looks.some(look => look.Channel === eObservationChannel.FireControl && look.Detected)).toBe(true);
});
