import { duel, FOUR_TUBES, sarhTubes, raiderTrack } from '../../fixtures/weapons';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order } from '../../../src/sim/ship/spaceShip';
import { selectionAfterStep } from '../../../src/game/contactSelection';
import { SHIPS } from '../../../src/sim/blueprints';
import { contactIdentity } from '../../../src/game/contactIdentity';
import { navContactDetails } from '../../../src/ui/navContactCard';
import { wpnContactDetails } from '../../../src/ui/wpnContactCard';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { eCategory, eObservationChannel } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { bridgeFixture } from '../../fixtures/sensors';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { applyOrder, fireControlEffectiveness } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { lockInterval } from '../../../src/sim/sensors/radar';



test('SARH leaves only under the LOCK, and the target hears LAUNCH on the illuminator from the tube', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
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
  step(SENSOR_TUNING.tracker.radarVisits * lockInterval(player.sensors.radar) - SIM_DT);
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(encounter.torpedoes[0].seekerOn).toBe(false);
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
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  const stage = () => shipView(player).tracks.find(t => t.number === number)!.searchStage;
  expect(stage()).toBeDefined();
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  step(SENSOR_TUNING.esm.update_s);
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: true });
  expect(raider.rwr).toMatchObject({ radarSignal: false, lock: false });
  order({ kind: 'lock', track: number });
  const track = player.sensors.contacts.Records.find((item) => item.number === number)!;
  const previousUpdate = track.lastUpdate;
  step(lockInterval(player.sensors.radar) + 1);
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
  step(4 * SENSOR_TUNING.radar.scan_s);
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

test('the LOCK follows the strongest echo in its gate: the beam, the held track and a semi-active round move to it', () => {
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
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: number });
  step(SENSOR_TUNING.tracker.radarVisits * lockInterval(player.sensors.radar));
  order({ kind: 'launch', track: number, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  step(lockInterval(player.sensors.radar));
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
  // The next dwell measures it: the LOCK and the semi-active round move to the track it is measured into.
  step(lockInterval(player.sensors.radar));
  const lock = shipView(player).lock;
  expect(lock).not.toBeNull();
  expect(player.sensors.contacts.RecordByKey(passer.id)?.number).toBe(lock);
  expect(encounter.torpedoes[0].trackNumber).toBe(lock);
});

test.each(['fixed', 'deployed'])('a %s repeater echo takes the held selection and SARH while its source gets the warning', episode =>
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
    let selected = { kind: 'track' as const, number: original.number, reference: original.reference };
    applyOrder(shooter, { kind: 'lock', track: original.number });
    for (let t = 100; t <= 180; t++) stepEncounter(encounter, 1);
    applyOrder(shooter, { kind: 'launch', track: original.number, tube: 0 });
    if (episode === 'deployed') applyOrder(target, { kind: 'drfm' });
    else
    {
        target.ew.drfm.ghosts = [{ key: 1_020_000, range_km: 5, radial_kms: 0, bearing: 0 }];
        target.ew.drfm.until = 480;
    }
    expect(original.category).toBe(eCategory.Vessel);
    let samples = 0;
    for (let t = 181; t <= 260; t++)
    {
        stepEncounter(encounter, 1);
        const hit = shooter.units.avionics.cms.Looks.find(look => look.Detected && look.Channel === eObservationChannel.FireControl);
        const current = selectionAfterStep(shipView(shooter, null, t), selected);
        expect(current?.kind).toBe('track');
        if (current?.kind !== 'track' || current.reference === undefined) throw new Error('Lost the selected track');
        selected = { kind: 'track', number: current.number, reference: current.reference };
        if (!hit || hit.Source === null || !target.ew.drfm.ghosts.some(ghost => ghost.key === hit.Source)) continue;
        const echo = picture.RecordByKey(hit.Source)!;
        if (echo.number !== picture.RecordByKey(target.id)?.number)
        {
            samples++;
            expect(echo.hull ?? echo.claim ?? echo.lastIff).toBeUndefined();
            expect(echo.sideSure).toBeFalsy();
            if (samples === 1)
            {
                expect(echo.category).toBe(eCategory.Vessel);
                expect(echo.categorySure).toBe(false);
            }
        }
        expect(shooter.sensors.radar.lock).toBe(echo.number);
        expect(current).toMatchObject({ number: echo.number, reference: echo.reference });
        expect(encounter.torpedoes[0].trackNumber).toBe(echo.number);
        expect(shooter.sensors.radar.illuminated).toBe(target.id);
        expect(target.rwr.launch).toBe(true);
        expect(echo.iff ?? null).toBeNull();
    }
    expect(samples).toBeGreaterThan(1);
});

test.each([
    { distance: 374, open: false, offset: 2.1, captures: false, identifies: false },
    { distance: 374, open: false, offset: 1.5, captures: true, identifies: false },
    { distance: 600, open: false, offset: 2.1, captures: true, identifies: true },
    { distance: 4205, open: false, offset: 2.1, captures: true, identifies: false },
    { distance: 374, open: true, offset: 2.1, captures: false, identifies: false },
])('continuous lock at $distance km, echo offset $offset km, XPDR $open', ({ distance, open, offset, captures, identifies }) =>
{
    const { player, raider, encounter } = duel(distance, SHIPS.sentinel, SHIPS.burevestnik);
    for (const ship of [player, raider])
    {
        ship.helm.s = { ...ship.helm.s, pos: { x: ship === player ? 0 : distance, y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
        applyOrder(ship, { kind: 'radar', on: true });
        applyOrder(ship, { kind: 'transponder', on: open && ship === raider });
    }
    applyOrder(player, { kind: 'radarRange', km: 13_000 });
    applyOrder(player, { kind: 'fireControl', on: true });
    const step = (n: number) => { for (let i = 0; i < n; i++) stepEncounter(encounter, 1); };
    step(100);
    const original = raiderTrack(player, raider);
    applyOrder(player, { kind: 'lock', track: original });
    step(80);
    const picture = player.sensors.contacts;
    const before = picture.RecordByNumber(original)!;
    expect(before.idSide).toBe(eSide.Red);
    if (distance <= 600) expect(before.designSure && before.sideSure).toBe(true);
    const key = 1_020_000;
    raider.ew.drfm.ghosts = [{ key, range_km: offset, radial_kms: 0, bearing: 0 }];
    raider.ew.drfm.until = 500;
    step(10);
    const held = () => shipView(player).tracks.find(t => t.number === player.sensors.radar.lock)!;
    const first = held();
    // At close range the refined track excludes a 2.1 km jump even without XPDR.
    if (!captures)
    {
        expect(first.number).toBe(original);
        step(80);
        expect(held().number).toBe(original);
        if (open) expect(held().iff?.pennant).toBe(raider.identity.pennant);
        else expect(held().hull?.pennant).toBe(raider.identity.pennant);
        const separate = picture.RecordByKey(key)!;
        expect(separate.number).not.toBe(original);
        expect(separate.idSide ?? separate.hull ?? separate.iff ?? separate.claim).toBeUndefined();
        return;
    }
    expect(first.number).toBe(picture.RecordByKey(key)?.number);
    expect(first.number).not.toBe(original);
    expect(first).toMatchObject({ category: eCategory.Vessel, classGuess: before.classGuess, designGuess: before.designGuess,
        designSure: false, classSure: false, sideSure: false });
    expect(first.hull ?? first.lastIff ?? first.iff ?? first.claim).toBeUndefined();
    expect(ContactReadout.Affiliation(first, eSide.Blue)).toBe('ENEMY?');
    if (distance <= 600)
    {
        const tentative = raider.identity.pennant + '?';
        expect(contactIdentity(first)).toMatchObject({ compact: tentative, full: tentative, stale: false });
        const selected = { kind: 'track' as const, number: first.number, reference: first.reference };
        for (const card of [navContactDetails, wpnContactDetails])
        {
            const fields = card(shipView(player), selected)!.fields;
            expect(fields.find(f => f.label === 'NAME')?.value).toBe(tentative);
            expect(fields.find(f => f.label === 'IFF')?.value).toBe('ENEMY?');
        }
    }
    // A powerful return is not a history. The first minute buys time for deception.
    for (let i = 0; i < 6; i++)
    {
        step(10);
        const target = held();
        expect(target.number).toBe(first.number);
        expect(target.category).toBe(eCategory.Vessel);
        expect(target.pennantGuess).toBe(first.pennantGuess);
        expect(ContactReadout.Affiliation(target, eSide.Blue)).toBe('ENEMY?');
    }
    step(50);
    // The 1.5 km offset remains inside one search cell. At long range the
    // shape is unresolved. Only the separate close return earns DECOY.
    if (identifies)
    {
        const suspect = held();
        expect(suspect.category).toBe(eCategory.Decoy);
        expect(suspect.inert).toBeFalsy();
        expect(contactIdentity(suspect)).toBeNull();
        expect(ContactReadout.Affiliation(suspect, eSide.Blue)).toBe('UNKNOWN');
        expect(ContactReadout.ClassLabel(suspect, false).value).toBe('DECOY?');
    }
    step(80);
    const later = held();
    expect(later.number).toBe(first.number);
    expect(!!later.inert).toBe(identifies);
    if (later.inert)
    {
        expect(later.category).toBe(eCategory.Decoy);
        expect(later.pennantGuess).toBeUndefined();
        expect(contactIdentity(later)).toBeNull();
        expect(later.idSide ?? later.classGuess ?? later.designGuess).toBeUndefined();
        expect(ContactReadout.Affiliation(later, eSide.Blue)).toBe('—');
    }
    else expect(ContactReadout.Affiliation(later, eSide.Blue)).toBe('ENEMY?');
    if (identifies) expect(picture.RecordByKey(raider.id)?.hull?.pennant).toBe(raider.identity.pennant);
});
