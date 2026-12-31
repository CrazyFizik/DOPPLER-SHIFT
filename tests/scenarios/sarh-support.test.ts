import { expect, test } from 'vitest';
import { radarSelectionOrder, tubeOrder, visibleSelection } from '../../src/game/contactSelection';
import { radarSwitchOrders } from '../../src/input/bridgeRadar';
import { SHIPS } from '../../src/sim/blueprints';
import { sampleBeam } from '../../src/sim/encounter/weaponPhases';
import { eTrackStatus } from '../../src/sim/sensors/enums';
import { createEncounter, encounterTime, stepEncounter } from '../../src/sim/ship/encounter';
import { eSide } from '../../src/sim/ship/enums';
import { createDefaultFlight } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView } from '../../src/sim/ship/view';
import { eGuidanceMode, eGuidanceState } from '../../src/sim/weapons/enums';

for (const family of ['sarh', 'dual'] as const)
test.each([4500, 1800, 1180, 600])('bridge selection moves fire control without reassigning ' + family + ' at %i km', distance =>
{
    const helm = new PlayerHelm();
    const blueprint = SHIPS.burevestnik;
    function vessel(id: number, x: number, y: number)
    {
        const ship = createSpaceShip(id, { side: id === 1 ? eSide.Blue : eSide.Red, hullNumber: id * 10, blueprint },
            createDefaultFlight(blueprint), id === 1 ? helm : new PlayerHelm());
        ship.helm.s = { ...ship.helm.s, pos: { x, y }, vel: { x: 0, y: 0 } };
        ship.transponder.Switch(false);
        ship.sensors.radar.on = false;
        return ship;
    }
    const own = vessel(1, 0, 0);
    own.Bay.Issue({ [family]: 1 });
    const a = vessel(2, distance, 0);
    // Present the beam at release. A later turn can deny the autonomous echo.
    a.helm.s.heading = Math.PI / 2;
    const b = vessel(3, 0, 4100);
    const world = createEncounter(42, [own, a, b]);
    const view = () => shipView(own, null, undefined, world.environment, world.snapshot);
    const track = (id: number) => own.sensors.contacts.RecordByKey(id);
    const confirmed = (id: number) => track(id)?.pos != null && track(id)?.status === eTrackStatus.Confirmed;
    helm.push({ kind: 'mti', on: false });
    for (const order of radarSwitchOrders(view().radar)) helm.push(order);
    for (let i = 0; i < 500 && !(confirmed(a.id) && confirmed(b.id)); i++) stepEncounter(world, 1);
    expect(confirmed(a.id) && confirmed(b.id)).toBe(true);
    const first = track(a.id)!.number;
    const second = track(b.id)!.number;
    function select(number: number, fire = false)
    {
        const frame = view();
        const selected = visibleSelection(frame, { kind: 'track', number });
        const lock = radarSelectionOrder(frame, selected);
        if (lock) helm.push(lock);
        const launch = fire && tubeOrder(frame, selected, 0);
        if (launch) helm.push(launch);
        stepEncounter(world, 1);
    }

    for (let i = 0; i < 120 && !world.torpedoes.length; i++) select(first, true);
    const round = world.torpedoes[0];
    expect(round?.type).toBe(family);
    for (let i = 0; i < 4; i++) select(first);
    const autonomous = family === 'dual' && distance === 600;
    // Nose-on, the intermediate target needs the ship's illumination despite an open receiver.
    a.helm.s.heading = 0;
    expect(round.seekerOn).toBe(true);
    expect(round.mode).toBe(eGuidanceMode.SemiActive);
    expect(round.aim).not.toHaveProperty('pos');
    expect(round.GuidanceState).toBe(eGuidanceState.Track);
    expect(round.Linked).toBe(false);
    expect(round.LastShipUpdate).toBeNull();
    expect(round.SourceTime).toBe(encounterTime(world));
    expect(round.homing).toBe(a.id);

    select(second);
    expect(view().lock).toBe(second);
    expect(sampleBeam(own, first, encounterTime(world))).toBeNull();
    expect(round.trackNumber).toBe(first);
    expect(round.LastShipUpdate).toBeNull();
    expect(round.GuidanceState).toBe(autonomous ? eGuidanceState.Track : eGuidanceState.Memory);
    expect(round.mode).toBe(family === 'dual' ? eGuidanceMode.Active : eGuidanceMode.SemiActive);
    for (let i = 0; i < 34; i++) select(second);
    expect(view().radar.fireControlReady).toBe(true);
    expect(round.LastShipUpdate).toBeNull();
    expect(round.homing).toBe(autonomous ? a.id : null);
    expect(!!a.rwr.seeker).toBe(autonomous);

    select(first);
    expect(view().radar.fireControlReady).toBe(false);
    expect(round.LastShipUpdate).toBeNull();
    for (let i = 0; i < 60 && !view().radar.fireControlReady; i++) select(first);
    expect(sampleBeam(own, first, encounterTime(world))).not.toBeNull();
    expect(round.LastShipUpdate).toBeNull();
    expect(round.homing).toBe(a.id);
    expect(round.SourceTime).toBe(encounterTime(world));
    expect(round.GuidanceState).toBe(eGuidanceState.Track);
    expect(round.mode).toBe(eGuidanceMode.SemiActive);
    expect(round.trackReference).toBe(track(a.id)!.reference);

    for (const order of radarSwitchOrders(view().radar)) helm.push(order);
    stepEncounter(world, 1);
    expect(view().radar).toMatchObject({ on: false, fireControlOn: false });
    expect(view().lock).toBeNull();
    expect(sampleBeam(own, first, encounterTime(world))).toBeNull();
    expect(round.LastShipUpdate).toBeNull();
    expect(round.trackNumber).toBe(first);
    expect(round.GuidanceState).toBe(autonomous ? eGuidanceState.Track : eGuidanceState.Memory);
});
