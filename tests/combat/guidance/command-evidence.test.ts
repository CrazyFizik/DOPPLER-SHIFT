import { expect, test } from 'vitest';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eGuidanceMode, eGuidanceState, eRoundEnd } from '../../../src/sim/weapons/enums';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TargetEstimate } from '../../../src/sim/weapons/guidance/TargetEstimate';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';

const zero = { x: 0, y: 0 };
const empty = { ships: [], objects: [] };
const quiet = { signatures: [], beam: null };
const noDraw = (): never => { throw new Error('Unexpected draw'); };

function runner(x: number, speed: number, left: number)
{
    const launch = Torpedo.Launch(3, { ownerId: 1, trackNumber: 8, launchNumber: 1, launched: 0,
        type: 'cmd', size: eTubeSize.Standard, pos: zero, vel: zero, aim: { pos: { x, y: 0 }, vel: zero, time: 0 } });
    return Torpedo.Restore({ ...launch.Snapshot(), vel: { x: speed, y: 0 }, armed: true, deltaVLeft: left });
}

function packet(time: number, x: number, rangedAt: number | null, observedAt = time, vel = zero)
{
    return { ...quiet, update: { ownerId: 1, trackNumber: 8, roundId: 3,
        time, observedAt, rangedAt, rangeHeld: rangedAt === observedAt, pos: { x, y: 0 }, vel } };
}

for (const dt of [1, 1 / 60])
{
    test('a passive update keeps steering without granting a sprint, including after restore, dt ' + dt, () =>
    {
        const x = 75;
        const round = runner(x, 5, 2);
        round.AdvanceFlight(dt, dt);
        round.Update(dt, dt, packet(dt, x, 0), empty, noDraw);
        const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
        for (const current of [round, copy])
        {
            expect(current.GuidanceState).toBe(eGuidanceState.Track);
            expect(current.mode).toBe(eGuidanceMode.Command);
            expect(current.SourceTime).toBe(dt);
            expect(current.RangedAt).toBe(0);
            current.AdvanceFlight(2 * dt, dt);
            expect(current.burning).toBe(false);
            current.Update(2 * dt, dt, packet(2 * dt, x, null, 2 * dt, { x: 0, y: 1 }), empty, noDraw);
            expect(current.RangedAt).toBeNull();
            expect(TargetEstimate.Project(current, 3 * dt).pos?.y).toBeCloseTo(dt, 10);
            current.AdvanceFlight(3 * dt, dt);
            expect(current.vel.y).toBeGreaterThan(0);
            current.Update(3 * dt, dt, { ...quiet, update: null }, empty, noDraw);
            expect(current.GuidanceState).toBe(eGuidanceState.Memory);
            expect(current.SourceTime).toBe(2 * dt);
            expect(current.RangedAt).toBeNull();
        }
        expect(copy.Snapshot()).toEqual(round.Snapshot());
    });

    test('a new ranged look restores sprint authority through a scheduled gap, dt ' + dt, () =>
    {
        const round = runner(100, 5, 2);
        for (const tick of [1, 2, 3, 4])
        {
            const time = tick * dt;
            round.AdvanceFlight(time, dt);
            expect(round.Throttle).toBeCloseTo(tick <= 2 ? 0 : 1, 10);
            const rangedAt = tick === 1 ? 0 : 2 * dt;
            round.Update(time, dt, packet(time, 100, rangedAt, Math.min(2, tick) * dt), empty, noDraw);
            expect(round.RangedAt).toBe(rangedAt);
        }
    });

    test('a bearing between scheduled radar looks cannot interrupt a held range, dt ' + dt, () =>
    {
        const round = runner(100, 5, 2);
        const look = packet(dt, 100, 0);
        look.update.rangeHeld = true;
        round.AdvanceFlight(dt, dt);
        round.Update(dt, dt, look, empty, noDraw);
        const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
        for (const current of [round, copy])
        {
            expect(current.RangedAt).toBe(0);
            expect(current.SourceTime).toBeGreaterThan(0);
            current.AdvanceFlight(2 * dt, dt);
            expect(current.Throttle).toBeCloseTo(1, 10);
        }
    });

    test('passing a prediction cannot trigger a delayed miss after ranging returns, dt ' + dt, () =>
    {
        const round = runner(20, 8, 1);
        for (let i = 1; i <= Math.round(40 / dt); i++)
        {
            const time = i * dt;
            round.AdvanceFlight(time, dt);
            const outcome = round.Update(time, dt, packet(time, 20, 0), empty, noDraw);
            if (outcome) throw new Error('Premature ' + outcome.kind + ' at ' + time);
        }
        expect(round.passed).toBe(false);
        expect(round.pos.x - 20).toBeGreaterThan(200);
        round.AdvanceFlight(40 + dt, dt);
        expect(round.Update(40 + dt, dt, packet(40 + dt, 20, 40 + dt), empty, noDraw)).toBeNull();
    });

    test('a physical encounter still bursts with a predicted range, dt ' + dt, () =>
    {
        const round = runner(700, 5, 1);
        const pos = { x: TORPEDOES.cmd.fuse.proximity_km + 2.5 * dt, y: 0 };
        round.AdvanceFlight(dt, dt);
        const scene = { ships: [{ id: 9, start: pos, end: pos, destroyed: false }], objects: [] };
        expect(round.Update(dt, dt, packet(dt, 700, 0), scene, noDraw)?.kind).toBe(eRoundEnd.Burst);
    });
}

test('a snapshot cannot claim range more recent than the last observation', () =>
{
    const seed = runner(500, 4, 1).Snapshot();
    for (const rangedAt of [1, NaN, Infinity])
        expect(() => Torpedo.Restore({ ...seed, rangedAt })).toThrow(/range/i);
});
