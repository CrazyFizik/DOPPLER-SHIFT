import { direction, point } from '../../fixtures/guidance';
import { at, searching } from '../../fixtures/sensors';
import { expect, test } from 'vitest';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { duel, placedRound } from '../../fixtures/weapons';
import { eFixSource, eGuidanceMode, eGuidanceState, eNavigationPhase, eRoundEnd, eRoundFormat, eThrustPhase } from '../../../src/sim/weapons/enums';
import type { RoundState } from '../../../src/sim/weapons/torpedo/RoundState';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TorpedoCatalogue, TORPEDO_TYPES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { TargetEstimate } from '../../../src/sim/weapons/guidance/TargetEstimate';
import { ThrustProfile } from '../../../src/sim/weapons/torpedo/ThrustProfile';
import type { TorpedoType } from '../../../src/sim/weapons/catalog/TorpedoBlueprint';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';

function flight(type: TorpedoType, size: eTubeSize, range: number, speed: number): RoundState
{
    const model = TorpedoCatalogue.Get(type, size);
    return {
        format: eRoundFormat.Split, type, size, id: 1, ownerId: 2, launchNumber: 1, trackNumber: 3, launched: 0,
        pos: { x: 0, y: 0 }, vel: { x: speed, y: 0 },
        aim: type === 'cmd' ? { pos: { x: range, y: 0 }, vel: { x: 0, y: 0 }, time: 0 } : direction(),
        mode: type === 'arm' ? eGuidanceMode.AntiRadiation : type === 'cmd' ? eGuidanceMode.Command : eGuidanceMode.SemiActive,
        seekerOn: !model.midcourse, homing: null, closest: null, armed: true, burning: false, launchVelocity: { x: speed, y: 0 }, deltaVLeft: model.motor.deltaV_kms,
    };
}

test.each(['arm', 'cmd', 'dual'] as const)('%s uses the fitted cruise budget even with a receiver on', type =>
{
    for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy])
    {
        const model = TorpedoCatalogue.Get(type, size);
        const observe = (round: Torpedo, distance: number) =>
        {
            if (type !== 'cmd')
            {
                const signal = at(3, distance, 0, { ...searching(), rcs: 1e9, aspectDependent: false });
                round.Update(0, 1, { update: null, beam: null, signatures: [signal] }, { ships: [], objects: [] }, () => 0);
                expect(round.homing).toBe(signal.id);
            }
            return round;
        };
        const round = observe(Torpedo.Restore(flight(type, size, 12000, model.motor.cruise_kms + 1)), 12000);
        round.AdvanceFlight(1, 1);
        expect(round.deltaVLeft).toBe(model.motor.deltaV_kms);
        expect(round.burning).toBe(false);
        // The same instantaneous speed has two histories. A larger, slower motor on a full tank
        // can commit earlier with a full tank. The other round already paid for cruise.
        const { motor, fuse } = model;
        const left = motor.deltaV_kms - motor.cruise_kms;
        const speed = motor.cruise_kms + 1;
        const distance = fuse.proximity_km + (speed + left / 2) * left / motor.accel_kms2 + 1;
        const entry = { ...flight(type, size, distance, model.motor.cruise_kms + 1),
            guidanceState: eGuidanceState.Track, seekerOn: true };
        const inherited = observe(Torpedo.Restore(entry), distance);
        inherited.AdvanceFlight(1, 1);
        expect(inherited.NavigationPhase).toBe(eNavigationPhase.Terminal);
        expect(inherited.burning).toBe(true);
        const near = observe(Torpedo.Restore({ ...entry, launchVelocity: { x: 1, y: 0 }, deltaVLeft: left }), distance);
        near.AdvanceFlight(1, 1);
        expect(near.burning).toBe(false);
        expect(near.deltaVLeft).toBe(left);
    }
});

test.each([1, 1 / 60])('cruise recovery requests only the missing impulse on every fit, dt %f', dt =>
{
    for (const type of TORPEDO_TYPES)
    {
        for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy])
        {
            const { motor } = TorpedoCatalogue.Get(type, size);
            const shortfall = motor.accel_kms2 * dt / 4;
            const speed = motor.cruise_kms - shortfall;
            const seed = flight(type, size, 12000, speed);
            const round = Torpedo.Restore({ ...seed, launchVelocity: { x: 0, y: 0 },
                deltaVLeft: motor.deltaV_kms - speed, guidanceState: eGuidanceState.Track });
            const left = round.deltaVLeft;
            round.AdvanceFlight(dt, dt);
            expect(round.vel.x).toBeCloseTo(motor.cruise_kms, 12);
            expect(round.ThrustPhase).toBe(eThrustPhase.Boost);
            expect(round.Throttle).toBeCloseTo(0.25, 10);
            expect(left - round.deltaVLeft).toBeCloseTo(shortfall, 12);
            round.Update(dt, dt, { signatures: [], update: null, beam: null }, { ships: [], objects: [] }, () => 0);
            round.AdvanceFlight(2 * dt, dt);
            expect(round.ThrustPhase).toBe(eThrustPhase.Coast);
            expect(round.burning).toBe(false);
        }
    }
});

test.each([1, 1 / 60])('a supported sprint takes priority even just below cruise, dt %f', dt =>
{
    const model = TorpedoCatalogue.Get('cmd', eTubeSize.Standard);
    const { motor } = model;
    const shortfall = motor.accel_kms2 * dt / 4;
    const speed = motor.cruise_kms - shortfall;
    const left = motor.deltaV_kms - speed;
    const range = 100;
    expect(ThrustProfile.Close(motor, left, range, speed, model.fuse.proximity_km)).toBe(true);
    for (const held of [true, false])
    {
        const round = Torpedo.Restore({ ...flight('cmd', eTubeSize.Standard, range, speed),
            launchVelocity: { x: 0, y: 0 }, deltaVLeft: left, guidanceState: eGuidanceState.Track, rangeHeld: held });
        expect(round.NavigationPhase).toBe(held ? eNavigationPhase.Terminal : eNavigationPhase.Midcourse);
        round.AdvanceFlight(dt, dt);
        expect(round.ThrustPhase).toBe(held ? eThrustPhase.Sprint : eThrustPhase.Boost);
        expect(round.Throttle).toBeCloseTo(held ? 1 : 0.25, 10);
    }
});

test.each([1, 1 / 60])('the sprint boundary includes the core and uses the entire remaining tank at dt %f', dt =>
{
    const model = TorpedoCatalogue.Get('cmd', eTubeSize.Standard);
    const { motor } = model;
    const speed = motor.cruise_kms + 1;
    const left = 2 * motor.accel_kms2;
    const range = model.fuse.proximity_km + 2 * (speed + left / 2);
    function burn(d: number, state: eGuidanceState, passed = false, impulse = left)
    {
        const round = Torpedo.Restore({ ...flight('cmd', eTubeSize.Standard, d, speed),
            deltaVLeft: impulse, guidanceState: state, passed });
        round.AdvanceFlight(dt, dt);
        return impulse - round.deltaVLeft;
    }
    expect(burn(range, eGuidanceState.Track)).toBeCloseTo(motor.accel_kms2 * dt, 12);
    expect(burn(range + 0.01, eGuidanceState.Track)).toBe(0);
    expect(burn(range - 0.01, eGuidanceState.Track)).toBeCloseTo(motor.accel_kms2 * dt, 12);
    expect(burn(range - 0.01, eGuidanceState.Memory)).toBe(0);
    expect(burn(range - 0.01, eGuidanceState.Search)).toBe(0);
    expect(burn(range - 0.01, eGuidanceState.Track, true)).toBe(0);
    expect(burn(range - 0.01, eGuidanceState.Track, false, left / 2)).toBe(0);
});

test.each([1, 1 / 60])('the same tank pays for cruise recovery and the final burn in a long chase, dt %f', dt =>
{
    // A hard chase from matched velocity at the formation cruise distance.
    const start = 1800;
    const acceleration = 0.00981;
    const seed = flight('dual', eTubeSize.Standard, start, 0);
    const round = Torpedo.Restore(seed);
    let previous = { x: start, y: 0 };
    for (let step = 0; step * dt <= 900 && !round.Outcome; step++)
    {
        const time = step * dt;
        const pos = { x: start + acceleration * time * time / 2, y: 0 };
        const vel = { x: acceleration * time, y: 0 };
        const signal = at(3, pos.x, pos.y, { vel, rcs: 1e6, aspectDependent: false });
        round.AdvanceFlight(time, dt);
        round.Update(time, dt, { signatures: [signal], update: null, beam: null },
            { ships: [{ id: 3, start: previous, end: pos, destroyed: false }], objects: [] }, () => 0);
        previous = pos;
    }
    expect(round.Outcome?.kind).toBe(eRoundEnd.Burst);
    expect(round.deltaVLeft).toBe(0);
    expect(round.dryAt).toBeLessThan(round.Outcome!.time);
});

test.each([1, 1 / 60])('a partial boost tick empties the tank once, regardless of range at step %f', dt =>
{
    for (const near of [false, true])
    {
        const seed = flight('cmd', eTubeSize.Standard, near ? 2000 : 8000, 1);
        const { motor } = TorpedoCatalogue.ForRound(seed);
        const round = Torpedo.Restore({ ...seed, deltaVLeft: motor.accel_kms2 * dt / 2 });
        round.AdvanceFlight(dt, dt);
        expect(round.deltaVLeft).toBe(0);
        expect(round.dryAt).toBe(dt);
        expect(round.burning).toBe(true);
        expect(round.Throttle).toBeCloseTo(0.5, 12);
        round.Update(dt, dt, { signatures: [], update: null, beam: null }, { ships: [], objects: [] }, () => 0);
        round.AdvanceFlight(2 * dt, dt);
        expect(round.burning).toBe(false);
        expect(round.deltaVLeft).toBe(0);
        expect(round.dryAt).toBe(dt);
    }
});

test.each([1, 1 / 60])('the last partial boost goes dark at every bearing, dt %f', dt =>
{
    const seed = flight('cmd', eTubeSize.Standard, 8000, 0);
    const { motor } = TorpedoCatalogue.ForRound(seed);
    const left = motor.accel_kms2 * dt / 2;
    for (let degrees = 0; degrees < 360; degrees += 5)
    {
        const angle = degrees * Math.PI / 180;
        const pos = { x: 8000 * Math.cos(angle), y: 8000 * Math.sin(angle) };
        const round = Torpedo.Restore({ ...seed, aim: { ...point(seed.aim), pos }, deltaVLeft: left });
        round.AdvanceFlight(dt, dt);
        expect(round.deltaVLeft, String(degrees)).toBe(0);
        expect(round.dryAt).toBe(dt);
        expect(Math.hypot(round.vel.x, round.vel.y)).toBeCloseTo(left, 12);
        round.Update(dt, dt, { signatures: [], update: null, beam: null }, { ships: [], objects: [] }, () => 0);
        round.AdvanceFlight(2 * dt, dt);
        expect(round.burning).toBe(false);
    }
});

test('a common drift of the scene cannot turn an approaching estimate into a past one', () =>
{
    function sample(drift: number)
    {
        const { player, encounter } = duel();
        const round = placedRound(encounter, player.id, { x: -50000, y: -50000 }, 5, {
            held: true, type: 'cmd', launchVelocity: { x: drift, y: 0 }, vel: { x: drift + 3, y: 0 }, aim: { pos: { x: -49900, y: -50000 }, vel: { x: drift, y: 0 }, time: 0 },
        });
        stepEncounter(encounter, 1);
        expect(encounter.torpedoes).toContain(round);
        return { past: !!round.passed, remaining: round.deltaVLeft, x: round.pos.x - drift };
    }
    expect(sample(-5)).toEqual(sample(0));
});

test('a live round and the ship are published at the same end of the interval', () =>
{
    const { player, encounter } = duel();
    const round = placedRound(encounter, player.id, { x: -50000, y: -50000 }, 5, {
        held: true, vel: { x: 3, y: 0 },
    });
    stepEncounter(encounter, 1);
    const record = encounter.snapshot.find(s => s.id === round.id)!;
    expect(record.pos).toEqual(round.pos);
    expect(record.vel).toEqual(round.vel);
    expect(record.pos).not.toBe(round.pos);
    expect(record.ir).toBeGreaterThan(0);
});

test('a contact lost this step does not contribute an unobserved final position or reset the fix time', () =>
{
    const { player, raider, encounter } = duel(12000);
    applyOrder(raider, { kind: 'transponder', on: false });
    applyOrder(raider, { kind: 'radar', on: false });
    const round = placedRound(encounter, player.id, { x: 500, y: 0 }, 5, {
        held: true, type: 'arm', seekerOn: true, homing: raider.id, mode: eGuidanceMode.AntiRadiation, aim: { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 },
    });
    const lastFix = structuredClone(round.aim);
    stepEncounter(encounter, 1);
    expect(round.homing).toBeNull();
    expect(round.aim).toEqual(lastFix);
});

test('passing a stale estimate cannot report a miss on a contact first acquired at the end of the step', () =>
{
    const { player, raider, encounter } = duel(4000);
    applyOrder(raider, { kind: 'radar', on: true });
    const round = placedRound(encounter, player.id, { x: 3600, y: 1000 }, 5, {
        held: true, type: 'arm', seekerOn: true, aim: { pos: { x: 3700, y: 1000 }, vel: { x: 3, y: 0 }, time: 0 },
    });
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(round.aim.time).toBe(1);
    expect(encounter.disarmed).not.toContain(round.id);
    expect(encounter.torpedoes).toContain(round);
});

test('a close receding emitter can be caught after launch without an immediate MISS', () =>
{
    const { player, raider, encounter } = duel(4000);
    raider.Pds.Issue(0);
    applyOrder(raider, { kind: 'radar', on: true });
    player.helm.s.pos = { x: 3900, y: 1000 };
    raider.helm.s.vel = { x: 0.8, y: 0 };
    const { motor } = TorpedoCatalogue.Get('arm', eTubeSize.Standard);
    const round = placedRound(encounter, player.id, { ...player.helm.s.pos }, motor.deltaV_kms, {
        held: true, type: 'arm', seekerOn: true, homing: raider.id, aim: { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 },
    });
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(encounter.torpedoes).toContain(round);
    expect(round.deltaVLeft).toBeCloseTo(motor.deltaV_kms - motor.accel_kms2); // one second at the ARM motor's acceleration cap
    for (let t = 1; t < 200 && encounter.torpedoes.includes(round); t++) stepEncounter(encounter, 1);
    expect(encounter.detonations.map(event => event.id)).toEqual([round.id]);
    expect(encounter.disarmed).not.toContain(round.id);
});

test.each([1, 1 / 60])('a pass is determined by closest approach within the step at dt %f', dt =>
{
    const round = flight('cmd', eTubeSize.Standard, 100, 10);
    point(round.aim).vel = { x: 2, y: 0 };
    const passes = (offset: number) =>
    {
        const start = { x: 100 + offset * dt, y: 100 };
        round.pos = { x: start.x + 10 * dt, y: start.y };
        return TargetEstimate.Passed(round, start, dt, dt);
    };
    expect(passes(-10)).toBe(false);
    expect(passes(-7)).toBe(true); // Closest near the end, still nearer overall than at the start.
    expect(passes(0)).toBe(true);
    expect(passes(1)).toBe(false);
});

test.each([15, 40])('a pass %i km from the launcher before arming cannot end the flight', distance =>
{
    // ARM arms 50 km from its launcher. At 40 km that is 10 km past the target, outside the 5 km fuse.
    const { player, raider, encounter } = duel(4000);
    raider.Pds.Issue(0);
    applyOrder(raider, { kind: 'radar', on: true });
    player.helm.s.pos = { x: 4000 - distance, y: 1000 };
    raider.helm.s.vel = { x: 0, y: 0 };
    const round = placedRound(encounter, player.id, { x: 3990, y: 1000 }, 5, {
        held: true, type: 'arm', vel: { x: 20, y: 0 }, seekerOn: true, homing: raider.id, aim: { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 },
    });
    stepEncounter(encounter, 1);
    // The target crossed behind the receiver before the end sample.
    expect(round.homing).toBeNull();
    expect(round.passed).toBe(false);
    expect(round.armed).toBe(distance === 40);
    expect(encounter.torpedoes).toContain(round);
    expect(encounter.detonations).toEqual([]);
});

test.each([5, 0.1])('the rear bearing ends an armed flight only if it cannot reverse with %f km/s', budget =>
{
    const { player, raider, encounter } = duel(4000);
    applyOrder(raider, { kind: 'radar', on: true });
    raider.helm.s.vel = { x: 3, y: 0 };
    const round = placedRound(encounter, player.id, { x: 3998, y: 900 }, budget, {
        held: true, vel: { x: 8, y: 0 }, type: 'arm', seekerOn: true, homing: raider.id, aim: { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 },
    });
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(round.armed).toBe(true);
    expect(round.aim.bearing!.Angle_rad).toBeGreaterThan(Math.PI / 2);
    if (budget === 5)
    {
        expect(encounter.disarmed).toEqual([]);
        expect(encounter.torpedoes).toContain(round);
        expect(encounter.combatReports.get(player.id)?.some(e => e.kind === 'miss') ?? false).toBe(false);
        return;
    }
    expect(encounter.disarmed).toContain(round.id);
    expect(encounter.torpedoes).not.toContain(round);
    expect(encounter.combatReports.get(player.id)?.filter(e => e.kind === 'miss')).toHaveLength(1);
});

/** Continuous command support can follow a receding estimate long after the closest pass. */
function commandedPass(dt: number, speed: number, drift: number, updates = true, deltaVLeft = 1, duration = 300)
{
    const seed = flight('cmd', eTubeSize.Standard, 20, speed + drift);
    const round = Torpedo.Restore({ ...seed, deltaVLeft, aim: { ...point(seed.aim), vel: { x: drift, y: 0 } } });
    for (let i = 1; i <= duration / dt && !round.Outcome; i++)
    {
        const time = i * dt;
        round.AdvanceFlight(time, dt);
        const update = updates ? { ownerId: seed.ownerId, roundId: seed.id, trackNumber: seed.trackNumber,
            pos: { x: 20 + drift * time, y: 0 }, vel: { x: drift, y: 0 }, time, observedAt: time, rangedAt: time, rangeHeld: true } : null;
        round.Update(time, dt, { update, beam: null, signatures: [] }, { ships: [], objects: [] }, () => 1);
    }
    return round;
}

test.each([1, 1 / 60])('CMD stops after a supported pass beyond recovery at dt %f', dt =>
{
    for (const drift of [0, -31])
    {
        const round = commandedPass(dt, 8, drift);
        expect(round.passed).toBe(true);
        expect(round.deltaVLeft).toBeLessThan(1);
        expect(round.Outcome?.kind).toBe(eRoundEnd.Miss);
        const separation = round.pos.x - point(round.aim).pos.x;
        expect(separation).toBeGreaterThanOrEqual(WEAPON_TUNING.guidance.pastCheck_km);
        expect(separation).toBeLessThan(WEAPON_TUNING.guidance.pastCheck_km + 9 * dt);
    }
});

test.each([1, 1 / 60])('an unsupported CMD point can run out before, at or after fuse clearance at dt %f', dt =>
{
    const origin = { x: 0, y: 0 };
    const scene = { ships: [{ id: 2, start: origin, end: origin, destroyed: false }], objects: [] };
    const inputs = { update: null, beam: null, signatures: [] };
    const clearance = Torpedo.Restore(flight('cmd', eTubeSize.Standard, 20, 0)).ArmingDistance;
    for (const distance of [20, clearance, clearance + 1])
    {
        const round = Torpedo.Restore({ ...flight('cmd', eTubeSize.Standard, distance, 0),
            mode: null, seekerOn: false, armed: false });
        let tick = 0;
        const advance = () =>
        {
            const time = ++tick * dt;
            round.AdvanceFlight(time, dt);
            round.Update(time, dt, inputs, scene, () => 1);
        };
        while (round.pos.x < distance && tick < 100 / dt) advance();
        expect(round.pos.x).toBeGreaterThanOrEqual(distance);
        const remaining = round.deltaVLeft;
        advance();
        expect(round.GuidanceState).toBe(eGuidanceState.Waiting);
        expect(round.armed).toBe(distance >= clearance);
        while (tick < 100 / dt) advance();
        expect(round.pos.x).toBeGreaterThan(clearance);
        expect(round.armed).toBe(true);
        expect(round.deltaVLeft).toBe(remaining);
        expect(round.Outcome).toBeNull();
    }
});

test.each([1, 1 / 60])('LP coasts after an unsupported point and takes a fresh command after restore at dt %f', dt =>
{
    const waiting = commandedPass(dt, 8, 0, false, 1, 8);
    expect(waiting.passed).toBe(false);
    expect(waiting.Outcome).toBeNull();
    expect(waiting.armed).toBe(true);
    expect(waiting.deltaVLeft).toBe(1);
    expect(waiting.pos.x).toBeCloseTo(64, 9);
    const round = Torpedo.Restore(waiting.Snapshot());
    const scene = { ships: [], objects: [] };
    const report = { ownerId: 2, roundId: 1, trackNumber: 3, pos: { x: 160, y: 80 },
        vel: { x: 0, y: 0 }, rangeHeld: true };
    round.AdvanceFlight(8 + dt, dt);
    expect(round.burning).toBe(false);
    round.Update(8 + dt, dt, { beam: null, signatures: [], update: { ...report, time: 8 + dt, observedAt: 0, rangedAt: 0 } }, scene, () => 1);
    round.AdvanceFlight(8 + 2 * dt, dt);
    expect(round.deltaVLeft).toBe(1);
    const time = 8 + 2 * dt;
    round.Update(time, dt, { beam: null, signatures: [], update: { ...report, time, observedAt: time, rangedAt: time } }, scene, () => 1);
    expect(round.Outcome).toBeNull();
    expect(round.RangeHeld).toBe(true);
    round.AdvanceFlight(8 + 3 * dt, dt);
    expect(round.vel.y).toBeGreaterThan(0);
    expect(round.deltaVLeft).toBeLessThan(1);
});

test('link recovery on the pass cannot renew a point without a new observation', () =>
{
    const seed = flight('cmd', eTubeSize.Standard, 12, 8);
    const round = Torpedo.Restore({ ...seed, held: true, guidanceState: eGuidanceState.Track,
        lastSource: eFixSource.Ship, sourceTime: 0, rangedAt: 0, rangeHeld: true });
    const scene = { ships: [], objects: [] };
    round.AdvanceFlight(1, 1);
    round.Update(1, 1, { update: null, signatures: [], beam: null }, scene, () => 1);
    expect(round.GuidanceState).toBe(eGuidanceState.Memory);
    const repeat = { ownerId: 2, roundId: 1, trackNumber: 3, time: 2, observedAt: 0,
        rangedAt: 0, rangeHeld: true, pos: point(seed.aim).pos, vel: point(seed.aim).vel };
    round.AdvanceFlight(2, 1);
    round.Update(2, 1, { update: repeat, signatures: [], beam: null }, scene, () => 1);
    expect(round.LastShipUpdate).toBe(2);
    expect(round.SourceTime).toBe(0);
    expect(round.GuidanceState).toBe(eGuidanceState.Waiting);
    expect(round.Outcome).toBeNull();
    round.AdvanceFlight(3, 1);
    expect(round.NavigationPhase).toBe(eNavigationPhase.Terminal);
    expect(round.ThrustPhase).toBe(eThrustPhase.Sprint);
});

test('an exhausted command point cannot be revived by a projected copy of the last observation', () =>
{
    const seed = flight('cmd', eTubeSize.Standard, 1, 8);
    const round = Torpedo.Restore({ ...seed, held: true, guidanceState: eGuidanceState.Track,
        lastSource: eFixSource.Ship, sourceTime: 0, rangedAt: 0, rangeHeld: true });
    const scene = { ships: [], objects: [] };
    const packet = { ownerId: 2, roundId: 1, trackNumber: 3,
        pos: { x: 1, y: 0 }, vel: { x: 0, y: 0 }, observedAt: 0, rangedAt: 0, rangeHeld: true };
    round.AdvanceFlight(1, 1);
    round.Update(1, 1, { update: null, signatures: [], beam: null }, scene, () => 1);
    const copy = Torpedo.Restore(round.Snapshot());
    expect(copy.held).toBe(true);
    expect(copy.GuidanceState).toBe(eGuidanceState.Waiting);
    copy.AdvanceFlight(2, 1);
    copy.Update(2, 1, { update: { ...packet, time: 2 }, signatures: [], beam: null }, scene, () => 1);
    expect(copy.GuidanceState).toBe(eGuidanceState.Waiting);
    expect(copy.RangeHeld).toBe(false);
    expect(copy.armed).toBe(true);
    expect(copy.Outcome).toBeNull();
});

test.each([1, 1 / 60])('losing CMD support keeps the projected point until passage at dt %f', dt =>
{
    // The last point is moving away. Passing its original x coordinate is too early to stop steering.
    const initial = flight('cmd', eTubeSize.Standard, 10, 5);
    const round = Torpedo.Restore({ ...initial, held: true, guidanceState: eGuidanceState.Memory, mode: null,
        launchVelocity: { x: 0, y: 0 }, aim: { pos: { x: 10, y: 0.1 }, vel: { x: 2, y: 0 }, time: 0 } });
    const tick = (t: number) => {
        round.AdvanceFlight(t, dt);
        round.Update(t, dt, { update: null, beam: null, signatures: [] }, { ships: [], objects: [] }, () => 1);
    };
    for (let i = 1; i <= 3 / dt; i++) tick(i * dt);
    expect(round.pos.x).toBeGreaterThan(10);
    expect(round.vel.y).toBeGreaterThan(0);
    expect(round.burning).toBe(true);
    for (let i = 3 / dt + 1; i <= 6 / dt; i++) tick(i * dt);
    const fuel = round.deltaVLeft;
    expect(round.burning).toBe(false);
    tick(6 + dt);
    expect(round.deltaVLeft).toBe(fuel);
    expect(round.armed).toBe(true);
    expect(round.Outcome).toBeNull();
});

test.each([1, 1 / 60])('CMD spends even the last unit of impulse to arrest an opening at dt %f', dt =>
{
    const round = commandedPass(dt, 0.8, 0);
    expect(round.passed).toBe(true);
    expect(round.deltaVLeft).toBe(0);
    expect(round.dryAt).toBeDefined();
    expect(round.Outcome?.kind).toBe(eRoundEnd.Miss);
    expect(round.pos.x - point(round.aim).pos.x).toBeGreaterThanOrEqual(WEAPON_TUNING.guidance.pastCheck_km);
});

test.each([1, 1 / 60])('CMD can leave the gate, brake and close again on spendable impulse at dt %f', dt =>
{
    const outbound = commandedPass(dt, 3.65, 0, true, 6, 105);
    const inbound = commandedPass(dt, 3.65, 0, true, 6, 150);
    for (const round of [outbound, inbound])
    {
        expect(round.passed).toBe(true);
        expect(round.pos.x - point(round.aim).pos.x).toBeGreaterThan(WEAPON_TUNING.guidance.pastCheck_km);
        expect(round.Outcome).toBeNull();
    }
    expect(outbound.vel.x).toBeGreaterThan(0);
    expect(inbound.vel.x).toBeLessThan(0);
});
