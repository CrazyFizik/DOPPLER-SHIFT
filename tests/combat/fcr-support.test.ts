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
    const support = (ready: boolean) =>
    {
        expect(own.sensors.radar.lock).toBe(number);
        expect(!!lockedTrack(own, number)).toBe(ready);
        const controls = weaponControls(shipView(own), { kind: 'track', number });
        expect(controls.tubeNoChannel[0]).toBe(!ready);
    };
    return { own, other, encounter, number, step, support };
}

test('STT can warn before three good dwells allow a SARH launch, and early orders are rejected', () =>
{
    const { own, other, encounter, number, step, support } = scene();
    applyOrder(own, { kind: 'launch', track: number, tube: 0 });
    step(1);
    expect(encounter.torpedoes).toHaveLength(0);
    expect(own.weapons.lastLaunch_s).toBe(-Infinity);
    expect(other.rwr.lock).toBe(true);
    support(false);
    step(28);
    support(false);
    step(1);
    support(true);
    expect(weaponControls(shipView(own), { kind: 'track', number }).tubeFires[0]).toBe(true);
});

test('steady notch drops ICW after three misses, then STT reacquires on three fresh hits', () =>
{
    const { own, other, encounter, number, step, support } = scene();
    step(30);
    support(true);
    applyOrder(own, { kind: 'launch', track: number, tube: 0 });
    applyOrder(own, { kind: 'mti', on: true });
    step(29);
    expect(encounter.torpedoes).toHaveLength(1);
    expect(own.weapons.lastLaunch_s).toBe(encounter.torpedoes[0].launched);
    support(true);
    expect(other.rwr.launch).toBe(true);
    step(1);
    support(false);
    expect(fireControlMode(own)).toBe(eFireControlMode.Track);
    expect(other.rwr).toMatchObject({ lock: true, launch: false });
    applyOrder(own, { kind: 'mti', on: false });
    step(29);
    support(false);
    step(1);
    support(true);
    expect(fireControlMode(own)).toBe(eFireControlMode.Illuminate);
    expect(other.rwr).toMatchObject({ lock: false, launch: true });
});

test('an empty beam consumes dwells even with MTI off, a manual release cancels support immediately', () =>
{
    const { own, other, number, step, support } = scene();
    step(30);
    support(true);
    other.helm.s.pos.y += 2_000;
    step(29);
    support(true);
    step(1);
    support(false);
    expect(other.rwr.lock).toBe(false);
    other.helm.s.pos.y -= 2_000;
    step(30);
    support(true);
    applyOrder(own, { kind: 'lock', track: null });
    expect(lockedTrack(own, number)).toBeUndefined();
    applyOrder(own, { kind: 'lock', track: number });
    support(false);
});

test.each(['stop', 'jammer'] as const)('a %s breaks support without a retarget or an immediate return on one hit', reason =>
{
    const target = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const observer = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.pike }, new PlayerHelm());
    target.helm.s.pos = { x: 4_205, y: 0 };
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
    expect(recovery).toBeGreaterThan(20);
    expect(recovery).toBeLessThanOrEqual(60);
});
