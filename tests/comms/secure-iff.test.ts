/**
 * Secure IFF on the comms terminal: a dark ship answers
 * its own navy only through both terminals and a link budget that closes; its answer is a burst on
 * the net that every ESM in range hears. An open transponder answers anyone without a terminal.
 */
import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { contactIdentity } from '../../src/game/contactIdentity';
import { ContactReadout } from '../../src/ui/ContactReadout';
import { shipView } from '../../src/sim/ship/view';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { BandPlan } from '../../src/sim/comms/BandPlan';
import { eCommsNet, eFleetReport } from '../../src/sim/comms/enums';
import { FleetReport } from '../../src/sim/comms/FleetReport';
import { Emission } from '../../src/sim/sensors/signals/Emission';
import { eStandardIdentity, eEmitterKind, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { eSide } from '../../src/sim/ship/enums';
import { createSpaceShip, interrogate, PlayerHelm, type SpaceShip } from '../../src/sim/ship/spaceShip';

function dark(id: number, side: eSide, x_km: number): SpaceShip {
  const ship = createSpaceShip(id, { side, hullNumber: id + 10, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  ship.helm.s.pos = { x: x_km, y: 0 };
  ship.transponder.Switch(false);
  return ship;
}

const destroyTerminal = (ship: SpaceShip): void => { ship.units.avionics.comms.Destroy(); };

test('a dark ship answers its own navy only while both terminals work', () => {
  const asking = dark(1, eSide.Blue, 0);
  const answering = dark(2, eSide.Blue, 1_000);
  expect(interrogate(answering, asking)?.name).toBe(answering.identity.name);
  expect(interrogate(answering, dark(3, eSide.Red, 0))).toBeNull();
  destroyTerminal(asking);
  expect(interrogate(answering, asking)).toBeNull();
  const answeringDead = dark(4, eSide.Blue, 1_000);
  destroyTerminal(answeringDead);
  expect(interrogate(answeringDead, dark(5, eSide.Blue, 0))).toBeNull();
});

test('two civilians share no navy key, but a public transponder still answers', () =>
{
    const observer = dark(1, eSide.Neutral, 0);
    const other = dark(2, eSide.Neutral, 200);
    expect(interrogate(other, observer)).toBeNull();
    other.transponder.Switch(true);
    expect(interrogate(other, observer)?.shipClass).toBe(other.blueprint.name);
});

test.each([false, true])('the same public reply proves no new friendship but preserves previous authentication (%s)', verified =>
{
    const observer = dark(1, eSide.Blue, 0);
    const ally = dark(2, eSide.Blue, 1000);
    observer.sensors.radar.on = true;
    ally.transponder.Switch(true);
    const encounter = createEncounter(7, [observer, ally]);
    const reading = () =>
    {
        for (let i = 0; i < 120; i++) stepEncounter(encounter, 1);
        return shipView(observer).tracks.find(track => track.iff?.pennant === ally.identity.pennant)!;
    };
    const authenticated = verified ? reading() : undefined;
    if (authenticated) expect(ContactReadout.Affiliation(authenticated, eSide.Blue)).toBe('FRIENDLY');
    destroyTerminal(ally);
    const publicOnly = reading();
    if (authenticated) expect(publicOnly.reference).toBe(authenticated.reference);
    expect(publicOnly.designGuess).toBe(ally.blueprint.name);
    expect(ContactReadout.Affiliation(publicOnly, eSide.Blue)).toBe(verified ? 'FRIENDLY' : 'FRIENDLY?');
    expect(contactIdentity(publicOnly)?.full).toContain(ally.identity.name);
    expect(contactIdentity(publicOnly)?.description).toMatch(/transponder/i);
    expect(publicOnly.clues?.some(clue => clue.startsWith('XPDR '))).toBe(true);
    expect(publicOnly.clues?.some(clue => clue.startsWith('IFF '))).toBe(false);
});

test('a CMS outage ends current authentication, preserves the last reply and allows a new challenge on recovery', () => {
  const observer = dark(1, eSide.Blue, 0);
  const ally = dark(2, eSide.Blue, 1_000);
  observer.sensors.radar.on = true;
  const world = createEncounter(7, [observer, ally]);
  const reading = () => observer.sensors.contacts.RecordByKey(ally.id)!;
  const advance = () => { for (let i = 0; i < 180; i++) stepEncounter(world, 1); };
  advance();
  expect(reading().identity).toBe(eStandardIdentity.Friend);
  const remembered = reading().reference;
  observer.units.avionics.cms.SetSwitchedOff(true);
  stepEncounter(world, 1);
  expect(reading()).toBeUndefined();
  expect(shipView(observer).tracks).toEqual([]);
  observer.units.avionics.cms.SetSwitchedOff(false);
  stepEncounter(world, 1);
  expect(reading().reference).toBe(remembered);
  expect(reading().iff).toBeUndefined();
  expect(reading().identity).toBe(eStandardIdentity.Friend);
  expect(contactIdentity(reading())).toMatchObject({ compact: ally.identity.pennant + '*', stale: true });
  expect(reading().lastIff?.pennant).toBe(ally.identity.pennant);
  expect(reading().clues?.some(c => c.startsWith('IFF ')) ?? false).toBe(false);
  const history = reading().replyAt!;
  // A fresh run at the selected scale can take three full turns.
  const reacquire = Math.ceil(CmsTuning.Run * RadarControls.Frame_s(observer.sensors.radar));
  for (let i = 0; i < reacquire && !reading().iff; i++) stepEncounter(world, 1);
  expect(reading().replyAt).toBeGreaterThan(history);
  expect(reading().iff?.pennant).toBe(ally.identity.pennant);
  expect(reading().identity).toBe(eStandardIdentity.Friend);
});

test('a delayed fleet position refreshes the fix without extending a direct IFF answer', () =>
{
    const observer = dark(1, eSide.Blue, 0);
    const ally = dark(2, eSide.Blue, 1000);
    observer.sensors.radar.on = true;
    const world = createEncounter(7, [observer, ally]);
    const initial = 180;
    for (let t = 1; t <= initial; t++) stepEncounter(world, 1);
    const row = observer.sensors.contacts.RecordByKey(ally.id)!;
    expect(row.iff?.pennant).toBe(ally.identity.pennant);
    const last = row.replyAt!;
    const limit = CmsTuning.SourceRecent_s[eTrackSource.Radar];
    world.Depart(world.ships.at(-1)!.id);
    // The bridge hears an earlier manoeuvre report on the next pass.
    const at = last + limit - 10;
    for (let t = initial + 1; t <= at; t++) stepEncounter(world, 1);
    observer.units.avionics.comms.Receive(new FleetReport(eFleetReport.Maneuver, ally.id, at, ally.helm.s.pos, ally.helm.s.vel, null));
    for (let t = at + 1; t <= last + limit; t++) stepEncounter(world, 1);
    expect(row.lastUpdate).toBe(at);
    expect(row.iff?.pennant).toBe(ally.identity.pennant);
    stepEncounter(world, 1);
    expect(row.iff).toBeUndefined();
    expect(row.replyAt).toBe(last);
    expect(row.identity).toBe(eStandardIdentity.Friend);
    expect(contactIdentity(row)?.compact).toBe(ally.identity.pennant + '*');
    expect(row.clues?.some(c => c.startsWith('IFF ' + ally.identity.pennant))).toBe(false);
});

// A contact is one source, and what is known of it stays until it is lost.
test.each([1000, 5100])('a friend that returns in silence at %i km is remembered', distance =>
{
    const observer = dark(1, eSide.Blue, 0);
    const ally = dark(2, eSide.Blue, 1000);
    observer.sensors.radar.on = true;
    const world = createEncounter(7, [observer, ally]);
    let time = 0;
    const advance = (seconds: number) =>
    {
        for (let i = 0; i < seconds; i++) stepEncounter(world, 1);
        time += seconds;
        const owner = observer.sensors.contacts.RecordByKey(ally.id)!;
        return shipView(observer, null, time).tracks.find(t => t.reference === owner.reference)!;
    };
    const first = advance(360);
    expect(first.iff?.pennant).toBe(ally.identity.pennant);
    const checkHistory = (track: typeof first) =>
    {
        expect(track.reference).toBe(first.reference);
        expect(track.identity).toBe(eStandardIdentity.Friend);
        expect(ContactReadout.Affiliation(track, eSide.Blue)).toBe('FRIENDLY');
        expect(ContactReadout.TypeLabel(track).value).toBe(ContactReadout.TypeLabel(first).value);
        expect(ContactReadout.ProjectLabel(track).value).toBe(ContactReadout.ProjectLabel(first).value);
        expect(contactIdentity(track)).toMatchObject({ compact: ally.identity.pennant + '*', stale: true });
        expect(track.clues?.some(c => c.startsWith('IFF ' + ally.identity.pennant)) ?? false).toBe(false);
    };
    world.Depart(world.ships.at(-1)!.id);
    const withoutLooks = advance(CmsTuning.SourceRecent_s[eTrackSource.Radar] + 1);
    expect(withoutLooks.iff).toBeUndefined();
    checkHistory(withoutLooks);
    expect(withoutLooks.status).toBe(eTrackStatus.Confirmed);
    ally.helm.s.pos.x = distance;
    world.Join(ally);
    ally.units.avionics.comms.SetSwitchedOff(true);
    const silent = advance(120);
    expect(silent.reference).toBe(first.reference);
    expect(silent.status).toBe(eTrackStatus.Confirmed);
    expect(silent.iff).toBeNull();
    checkHistory(silent);
    ally.units.avionics.comms.SetSwitchedOff(false);
    // Allow the silent challenge to expire and the next sweep to elicit a new reply.
    const current = advance(CmsTuning.SourceRecent_s[eTrackSource.Radar] + shipView(observer).radar.frame_s);
    expect(current.reference).toBe(first.reference);
    expect(current.iff?.pennant).toBe(ally.identity.pennant);
    expect(contactIdentity(current)?.stale).toBe(false);
});

test('an ally beyond the terminals\' reach stays silent', () => {
  const asking = dark(1, eSide.Blue, 0);
  expect(interrogate(dark(2, eSide.Blue, 25_000), asking)).not.toBeNull();
  expect(interrogate(dark(3, eSide.Blue, 40_000), asking)).toBeNull();
});

test('an open transponder answers anyone without a terminal', () => {
  const ship = dark(1, eSide.Red, 50_000);
  destroyTerminal(ship);
  ship.transponder.Switch(true);
  expect(interrogate(ship, dark(2, eSide.Blue, 0))?.name).toBe(ship.identity.name);
  expect(interrogate(ship)?.name).toBe(ship.identity.name);
});

test('a burst is heard once on the net channel, within one ESM look, and never from a dead terminal', () => {
  const ship = dark(1, eSide.Blue, 0);
  const terminal = ship.units.avionics.comms;
  const fingerprint = Emission.Fingerprint('test', eEmitterKind.Datalink);
  expect(terminal.Transmissions(10, fingerprint)).toEqual([]);
  terminal.Burst(10);
  // Keyed after this tick's snapshot: heard in the next ESM interval only.
  expect(terminal.Transmissions(10, fingerprint)).toEqual([]);
  const [burst] = terminal.Transmissions(11, fingerprint);
  expect(burst.kind).toBe(eEmitterKind.Datalink);
  expect(Math.abs(burst.params.carrier_GHz / BandPlan.NetBand_GHz(eCommsNet.MartianRepublic) - 1)).toBeLessThan(0.01);
  expect(terminal.Transmissions(10 + 1 / 60, fingerprint)).toHaveLength(1);
  expect(terminal.Transmissions(11.5, fingerprint)).toEqual([]);
  terminal.Burst(20);
  destroyTerminal(ship);
  expect(terminal.Transmissions(21, fingerprint)).toEqual([]);
});

test('in an encounter, the secure challenge and answer go out as bursts on the net that enemy ESM hears', async () => {
  const { createEncounter, emptyEnvironment, stepEncounter } = await import('../../src/sim/ship/encounter');
  const { applyOrder } = await import('../../src/sim/ship/spaceShip');
  const { setFlightStep } = await import('../../src/sim/ship/flightState');
  const asking = dark(1, eSide.Blue, 0);
  const answering = dark(2, eSide.Blue, 800);
  const listener = dark(3, eSide.Red, 2_000);
  for (const ship of [asking, answering, listener]) {
    setFlightStep(ship.helm, 1);
    applyOrder(ship, { kind: 'coast' });
  }
  applyOrder(asking, { kind: 'radar', on: true });
  const encounter = createEncounter(5, [asking, answering, listener], emptyEnvironment());
  let heard = false;
  const identified = () => asking.sensors.contacts.Records.some(track => track.iff?.name === answering.identity.name);
  for (let t = 0; t < 240 && (!heard || !identified()); t++) {
    stepEncounter(encounter, 1);
    heard ||= listener.sensors.contacts.Records.some((track) => track.emitters?.some((emitter) => emitter.kind === eEmitterKind.Datalink));
  }
  expect(identified()).toBe(true);
  expect(heard).toBe(true);
});
