import '../fixtures/coldShips';
import { expect, test } from 'vitest';
import { weaponControls } from '../../src/game/contactSelection';
import { SHIPS } from '../../src/sim/blueprints';
import { eFireControlMode, eTrackMode } from '../../src/sim/sensors/enums';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { eSide } from '../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, fireControlMode, lockedTrack, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView } from '../../src/sim/ship/view';

function scene()
{
    const own = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const other = createSpaceShip(2, { side: eSide.Red, hullNumber: 22, blueprint: SHIPS.swift }, new PlayerHelm());
    other.helm.s.pos = { x: 4_205, y: 0 };
    other.helm.s.vel = { x: .02, y: 0 };
    other.helm.s.heading = Math.PI / 2;
    applyOrder(other, { kind: 'transponder', on: false });
    applyOrder(own, { kind: 'radar', on: true });
    const encounter = createEncounter(41, [own, other]);
    const step = (seconds: number) =>
    {
        for (let i = 0; i < seconds; i++) stepEncounter(encounter, 1);
    };
    step(240);
    const number = own.sensors.contacts.Records.find(row => row.key === 2)!.number;
    applyOrder(own, { kind: 'fireControl', on: true });
    applyOrder(own, { kind: 'lock', track: number });
    /** Seconds until the lock supports a weapon, or no longer does. */
    const until = (ready: boolean, limit = 600): number =>
    {
        for (let t = 1; t <= limit; t++)
        {
            step(1);
            if (!!lockedTrack(own, number) === ready) return t;
        }
        throw new Error(`no change in ${limit} s`);
    };
    const support = (ready: boolean) =>
    {
        expect(own.sensors.radar.lock).toBe(number);
        expect(!!lockedTrack(own, number)).toBe(ready);
        const controls = weaponControls(shipView(own), { kind: 'track', number });
        expect(controls.tubeNoChannel[0]).toBe(!ready);
    };
    return { own, other, encounter, number, step, support, until };
}

test('STT can warn before the ellipse fits the beam and allows a SARH launch, and early orders are rejected', () =>
{
    const { own, other, encounter, number, step, support, until } = scene();
    applyOrder(own, { kind: 'launch', track: number, tube: 0 });
    step(1);
    expect(encounter.torpedoes).toHaveLength(0);
    expect(own.Wcs.LastLaunch).toBe(-Infinity);
    expect(other.rwr.lock).toBe(true);
    support(false);
    // The search alone leaves an ellipse wider than the beam. A few dwells shrink it.
    expect(until(true)).toBeLessThanOrEqual(30);
    support(true);
    expect(weaponControls(shipView(own), { kind: 'track', number }).tubeFires[0]).toBe(true);
});

test('a steady notch lets the ellipse grow out of the beam and ends ICW, and fresh echoes bring it back', () =>
{
    const { own, other, encounter, number, step, support, until } = scene();
    step(30);
    support(true);
    applyOrder(own, { kind: 'launch', track: number, tube: 0 });
    applyOrder(own, { kind: 'mti', on: true });
    step(9);
    expect(encounter.torpedoes).toHaveLength(1);
    expect(own.Wcs.LastLaunch).toBe(encounter.torpedoes[0].launched);
    support(true);
    expect(other.rwr.launch).toBe(true);
    // Nothing breaks at once. The silent mark coasts and its error grows.
    expect(until(false)).toBeGreaterThan(20);
    support(false);
    expect(fireControlMode(own)).toBe(eFireControlMode.Track);
    expect(other.rwr).toMatchObject({ lock: true, launch: false });
    applyOrder(own, { kind: 'mti', on: false });
    expect(until(true)).toBeLessThanOrEqual(60);
    support(true);
    expect(fireControlMode(own)).toBe(eFireControlMode.Illuminate);
    expect(other.rwr).toMatchObject({ lock: false, launch: true });
});

test('a target outside the beam is not in the lock, a manual release cancels support immediately', () =>
{
    const { own, other, number, step, support, until } = scene();
    step(30);
    support(true);
    // No other set may tell the CMS where the ship has gone.
    applyOrder(own, { kind: 'radar', on: false });
    for (const set of [own.Cms.Irst, own.Cms.Esm, own.Cms.Pcl]) set.SetSwitchedOff(true);
    other.helm.s.pos.y += 2_000;
    step(2);
    // Nothing answers from the beam on the mark, so the ship hears no lock.
    expect(other.rwr.lock).toBe(false);
    support(false);
    other.helm.s.pos.y -= 2_000;
    applyOrder(own, { kind: 'radar', on: true });
    // A past dwell cannot authorise a new shot as soon as the object re-enters.
    own.sensors.radar.lockPhase = 0;
    step(1);
    support(false);
    until(true);
    support(true);
    applyOrder(own, { kind: 'lock', track: null });
    expect(lockedTrack(own, number)).toBeUndefined();
    applyOrder(own, { kind: 'lock', track: number });
    support(false);
});

test.each(['stop', 'jammer'] as const)('a %s breaks support without a retarget, and support returns with the echo', reason =>
{
    const target = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const observer = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.pike }, new PlayerHelm());
    target.helm.s.pos = { x: 5_005, y: 0 };
    target.helm.s.vel = { x: .5, y: 0 };
    target.helm.s.heading = Math.PI / 2;
    observer.helm.s.heading = 0;
    for (const ship of [target, observer]) applyOrder(ship, { kind: 'transponder', on: false });
    applyOrder(observer, { kind: 'radar', on: true });
    applyOrder(observer, { kind: 'radarRange', km: 20_000 });
    applyOrder(observer, { kind: 'fireControl', on: true });
    applyOrder(observer, { kind: 'mti', on: reason === 'stop' });
    const action = createEncounter(7, [target, observer]);
    let number: number | null = null;
    let lost = false;
    let recovery = 0;
    for (let t = 1; t <= 540; t++)
    {
        if (t === 241)
        {
            expect(observer.units.avionics.fireControl.HasSolution).toBe(true);
            if (reason === 'stop') applyOrder(target, { kind: 'stop' });
            else applyOrder(target, { kind: 'jammer', on: true });
        }
        if (t === 481)
        {
            expect(lost).toBe(true);
            expect(observer.units.avionics.fireControl.AcquisitionFailed).toBe(true);
            if (reason === 'stop')
            {
                expect(Math.hypot(target.helm.s.vel.x, target.helm.s.vel.y)).toBeLessThan(.001);
                expect(observer.sensors.contacts.RecordByNumber(number!)?.mode).toBe(eTrackMode.DeadReckoning);
                applyOrder(observer, { kind: 'mti', on: false });
            }
            else applyOrder(target, { kind: 'jammer', on: false });
        }
        stepEncounter(action, 1);
        const track = observer.sensors.contacts.RecordByKey(target.id);
        if (number === null && track?.pos)
        {
            number = track.number;
            applyOrder(observer, { kind: 'lock', track: number });
        }
        if (t <= 240) continue;
        expect(observer.sensors.radar.lock).toBe(number);
        const ready = observer.units.avionics.fireControl.HasSolution;
        if (t <= 480) lost ||= !ready;
        else if (ready) recovery ||= t - 480;
    }
    expect(recovery).toBeGreaterThan(0);
    expect(recovery).toBeLessThanOrEqual(60);
});
