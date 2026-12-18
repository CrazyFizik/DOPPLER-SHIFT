import { expect, test } from 'vitest';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, stockPds } from '../../../src/sim/ship/spaceShip';
import { duel, placedRound } from '../../fixtures/weapons';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { guidance, stepTorpedo, type Torpedo } from '../../../src/sim/weapons/torpedo';
import { TorpedoCatalogue } from '../../../src/sim/weapons/TorpedoCatalogue';
import { TorpedoFlight } from '../../../src/sim/weapons/TorpedoFlight';
import type { TorpedoType } from '../../../src/sim/weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';

function flight(type: TorpedoType, size: eTubeSize, range: number, speed: number): Torpedo
{
    const model = TorpedoCatalogue.Get(type, size);
    return {
        type, size, id: 1, ownerId: 2, launchNumber: 1, trackNumber: 3, launched: 0,
        pos: { x: 0, y: 0 }, vel: { x: speed, y: 0 },
        aim: { pos: { x: range, y: 0 }, vel: { x: 0, y: 0 }, time: 0 },
        mode: type === 'arm' ? eGuidanceMode.AntiRadiation : type === 'cmd' ? eGuidanceMode.Command : eGuidanceMode.SemiActive,
        seekerOn: !model.midcourse, homing: null, closest: null, armed: true, burning: false, launchVelocity: { x: speed, y: 0 }, deltaVLeft: model.motor.deltaV_kms,
    };
}

test.each(['arm', 'cmd', 'sarh'] as const)('%s uses the fitted cruise budget even with a receiver on', type =>
{
    for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy])
    {
        const model = TorpedoCatalogue.Get(type, size);
        const round = flight(type, size, 12000, model.motor.cruise_kms + 1);
        round.seekerOn = true;
        stepTorpedo(round, guidance(round, round.aim, 1), 1);
        expect(round.deltaVLeft).toBe(model.motor.deltaV_kms);
        expect(round.burning).toBe(false);
        round.aim.pos.x = round.pos.x + 2500;
        stepTorpedo(round, guidance(round, round.aim, 1), 1);
        expect(round.burning).toBe(true);
        expect(round.deltaVLeft).toBeCloseTo(model.motor.deltaV_kms - model.motor.accel_kms2, 10);
    }
});

test.each([1, 1 / 60])('a partial boost tick leaves the same reserve at step %f', dt =>
{
    for (const near of [false, true])
    {
        const round = flight('cmd', eTubeSize.Standard, near ? 2000 : 8000, 1);
        const { motor } = TorpedoCatalogue.ForRound(round);
        const tuning = WEAPON_TUNING.guidance;
        const reserve = motor.deltaV_kms * (near ? tuning.terminalReserve : tuning.midcourseReserve);
        round.deltaVLeft = reserve + motor.accel_kms2 * dt / 2;
        stepTorpedo(round, guidance(round, round.aim, dt), dt);
        expect(round.deltaVLeft).toBeCloseTo(reserve, 12);
        expect(round.burning).toBe(true);
        stepTorpedo(round, guidance(round, round.aim, dt), dt);
        expect(round.burning).toBe(false);
        expect(round.deltaVLeft).toBeCloseTo(reserve, 12);
    }
});

test('a common drift of the scene cannot turn an approaching estimate into a past one', () =>
{
    function sample(drift: number)
    {
        const { player, encounter } = duel();
        const round = placedRound(encounter, player.id, { x: -50000, y: -50000 }, 5, true);
        round.seekerOn = true;
        round.vel = { x: drift + 3, y: 0 };
        round.aim = { pos: { x: round.pos.x + 100, y: round.pos.y }, vel: { x: drift, y: 0 }, time: 0 };
        stepEncounter(encounter, 1);
        expect(encounter.torpedoes).toContain(round);
        return { past: !!round.passed, remaining: round.deltaVLeft, x: round.pos.x - drift };
    }
    expect(sample(-5)).toEqual(sample(0));
});

test('a live round and the ship are published at the same end of the interval', () =>
{
    const { player, encounter } = duel();
    const round = placedRound(encounter, player.id, { x: -50000, y: -50000 }, 5, true);
    round.vel = { x: 3, y: 0 };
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
    const round = placedRound(encounter, player.id, { x: 500, y: 0 }, 5, true);
    round.type = 'arm';
    round.seekerOn = true;
    round.homing = raider.id;
    round.mode = eGuidanceMode.AntiRadiation;
    round.aim = { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 };
    const lastFix = structuredClone(round.aim);
    stepEncounter(encounter, 1);
    expect(round.homing).toBeNull();
    expect(round.aim).toEqual(lastFix);
});

test('passing a stale estimate cannot report a miss on a contact first acquired at the end of the step', () =>
{
    const { player, raider, encounter } = duel(4000);
    applyOrder(raider, { kind: 'radar', on: true });
    const round = placedRound(encounter, player.id, { x: 3600, y: 1000 }, 5, true);
    round.type = 'arm';
    round.seekerOn = true;
    round.aim = { pos: { x: 3700, y: 1000 }, vel: { x: 3, y: 0 }, time: 0 };
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(round.aim.time).toBe(1);
    expect(encounter.disarmed).not.toContain(round.id);
    expect(encounter.torpedoes).toContain(round);
});

test('a close receding emitter can be caught after launch without an immediate MISS', () =>
{
    const { player, raider, encounter } = duel(4000);
    stockPds(raider, 0);
    applyOrder(raider, { kind: 'radar', on: true });
    player.helm.s.pos = { x: 3900, y: 1000 };
    raider.helm.s.vel = { x: 0.8, y: 0 };
    const round = placedRound(encounter, player.id, { ...player.helm.s.pos }, 8.5, true);
    round.type = 'arm';
    round.seekerOn = true;
    round.homing = raider.id;
    round.aim = { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 };
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(encounter.torpedoes).toContain(round);
    expect(round.deltaVLeft).toBeCloseTo(8.484);
    for (let t = 1; t < 200 && encounter.torpedoes.includes(round); t++) stepEncounter(encounter, 1);
    expect(encounter.detonations.map(event => event.id)).toEqual([round.id]);
    expect(encounter.disarmed).not.toContain(round.id);
});

test.each([1, 1 / 60])('a pass is determined by closest approach within the step at dt %f', dt =>
{
    const round = flight('arm', eTubeSize.Standard, 100, 10);
    round.aim.vel = { x: 2, y: 0 };
    const passes = (offset: number) =>
    {
        const start = { x: 100 + offset * dt, y: 100 };
        round.pos = { x: start.x + 10 * dt, y: start.y };
        return TorpedoFlight.Passed(round, start, dt, dt);
    };
    expect(passes(-10)).toBe(false);
    expect(passes(-7)).toBe(true); // Closest near the end, still nearer overall than at the start.
    expect(passes(0)).toBe(true);
    expect(passes(1)).toBe(false);
});

test.each([40, 70])('a pass %i km from the launcher before arming cannot end the flight', distance =>
{
    const { player, raider, encounter } = duel(4000);
    stockPds(raider, 0);
    applyOrder(raider, { kind: 'radar', on: true });
    player.helm.s.pos = { x: 4000 - distance, y: 1000 };
    raider.helm.s.vel = { x: 0, y: 0 };
    const round = placedRound(encounter, player.id, { x: 3990, y: 1000 }, 5, true);
    round.type = 'arm';
    round.vel = { x: 20, y: 0 };
    round.seekerOn = true;
    round.homing = raider.id;
    round.aim = { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 };
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(round.armed).toBe(distance === 70);
    expect(encounter.torpedoes).toContain(round);
    expect(encounter.detonations).toEqual([]);
});

test('a pass with the same contact at both ends still reports one miss', () =>
{
    const { player, raider, encounter } = duel(4000);
    applyOrder(raider, { kind: 'radar', on: true });
    raider.helm.s.vel = { x: 3, y: 0 };
    const round = placedRound(encounter, player.id, { x: 3998, y: 900 }, 5, true);
    round.vel = { x: 8, y: 0 };
    round.type = 'arm';
    round.seekerOn = true;
    round.homing = raider.id;
    round.aim = { pos: { ...raider.helm.s.pos }, vel: { ...raider.helm.s.vel }, time: 0 };
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(raider.id);
    expect(encounter.disarmed).toContain(round.id);
    expect(encounter.torpedoes).not.toContain(round);
    expect(encounter.combatReports.get(player.id)?.filter(e => e.kind === 'miss')).toHaveLength(1);
});
