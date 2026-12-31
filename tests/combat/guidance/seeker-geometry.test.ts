import { expect, test } from 'vitest';
import { at, searching } from '../../fixtures/sensors';
import { fitTestRound } from '../../fixtures/roundFit';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { add, fromAngle } from '../../../src/sim/vec';
import { eGuidanceMode, eGuidanceState } from '../../../src/sim/weapons/enums';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { direction } from '../../fixtures/guidance';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TorpedoCatalogue } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { TorpedoAssembly } from '../../../src/sim/weapons/catalog/TorpedoAssembly';
import { resolveParts, ROUND_PLANS } from '../../../src/sim/weapons/catalog/torpedoParts';
import type { TorpedoType } from '../../../src/sim/weapons/catalog/TorpedoBlueprint';

const zero = { x: 0, y: 0 };
const cue = { x: 400, y: 0 };
const empty = { ships: [], objects: [] };
const noDraw = (): never => { throw new Error('Unexpected draw'); };

function launch(type: TorpedoType, size = eTubeSize.Standard)
{
    return Torpedo.Launch(4, {
        ownerId: 1, launchNumber: 1, trackNumber: 11, type, size,
        launched: 0, pos: zero, vel: zero, aim: type === 'cmd' ? { pos: cue, vel: zero, time: 0 } : direction(),
    });
}

function source(round: Torpedo, angle: number, id = 2, signal: Partial<ISignature> = searching())
{
    const pos = add(round.pos, fromAngle(angle * Math.PI / 180, 400));
    return at(id, pos.x, pos.y, signal);
}

function look(round: Torpedo, time: number, dt: number, signatures: ISignature[], supported = false)
{
    const update = supported ? { ownerId: round.ownerId, roundId: round.id, trackNumber: round.trackNumber,
        angle: 0, time, observedAt: time } : null;
    round.AdvanceFlight(time, dt);
    expect(round.Update(time, dt, { signatures, beam: null, update }, empty, noDraw)).toBeNull();
}

for (const dt of [1, 1 / 60])
{
    test.each([eGuidanceMode.SemiActive, eGuidanceMode.Active, eGuidanceMode.AntiRadiation, eGuidanceMode.Infrared])(
        '%s cannot distinguish depth or transverse velocity at matched reception, dt ' + dt, mode =>
    {
        const radar = mode === eGuidanceMode.SemiActive || mode === eGuidanceMode.Active;
        function history(depth: number, lateral: number)
        {
            let round = launch(mode === eGuidanceMode.Active ? 'dual' : radar ? 'sarh' : 'arm');
            return [0, 1, 2, 3, 4].map(tick =>
            {
                const time = tick * dt;
                round.AdvanceFlight(time, dt);
                // Both radar path legs start here. Compensate propagation to keep the received strengths fixed.
                const beam = mode === eGuidanceMode.SemiActive ? { from: round.pos, bearing: 0, halfWidth: 0.1,
                    illuminated: 2, transmitter: RadarBlueprints.FireControl.fcr200Ku, effectiveness: 1 } : null;
                const echo = (id: number, distance: number, strength: number) =>
                {
                    const power = strength * (distance / 1000) ** 2;
                    return at(id, round.pos.x + distance, round.pos.y, {
                        kind: id === 2 ? eObjectKind.Ship : eObjectKind.Chaff,
                        vel: { x: round.vel.x - 1, y: lateral }, aspectDependent: false,
                        ...(radar ? { rcs: 1024 * power * (distance / 1000) ** 2 }
                            : mode === eGuidanceMode.Infrared ? { ir: power } : searching(power)),
                    });
                };
                const signatures = tick === 2 ? [] : [echo(3, 250, 0.5), echo(2, depth, 1)];
                round.Update(time, dt, { update: null, beam, signatures }, empty, noDraw);
                expect(round.homing).toBe(tick === 2 ? null : 2);
                // On a blank RF look ARM also tries its infrared channel.
                expect(round.mode).toBe(tick === 2 && !radar ? eGuidanceMode.Infrared : mode);
                expect(round.aim.bearing?.Rate_rad_s).toBe(tick === 1 || tick === 4 ? 0 : null);
                if (tick === 2) round = Torpedo.Restore(structuredClone(round.Snapshot()));
                return round.Snapshot();
            });
        }
        // The close bit is legitimate evidence. Compare both sides of the new full-budget boundary.
        expect(history(4000, 80)).toStrictEqual(history(2000, -30));
        expect(history(500, 80)).toStrictEqual(history(750, -30));
    });

    test.each(['sarh', 'dual'] as const)('%s can follow A again after A → B → A, only DUAL searches autonomously, dt ' + dt, family =>
    {
        const round = launch(family);
        const beam = { from: zero, bearing: 0, halfWidth: 0.1, illuminated: 2,
            transmitter: RadarBlueprints.FireControl.fcr200Ku, effectiveness: 1 };
        const sample = (current: Torpedo, tick: number, illuminated: boolean, rcs: number) =>
        {
            const time = tick * dt;
            current.AdvanceFlight(time, dt);
            const signatures = [at(2, 400, 0, { rcs, aspectDependent: false })];
            current.Update(time, dt, { signatures, beam: illuminated ? beam : null, update: null }, empty, noDraw);
            const active = !illuminated && family === 'dual';
            expect(current.mode).toBe(active ? eGuidanceMode.Active : eGuidanceMode.SemiActive);
            expect(current.homing).toBe(rcs && (illuminated || active) ? 2 : null);
            expect(current.trackNumber).toBe(11);
            expect(current.aim).not.toHaveProperty('pos');
            expect(current.aim.bearing?.Rate_rad_s).toBeNull();
        };
        sample(round, 0, true, 256);
        sample(round, 1, true, 0);
        sample(round, 2, false, 0);
        const saved = Torpedo.Restore(structuredClone(round.Snapshot()));
        for (const current of [round, saved])
        {
            sample(current, 3, false, 256);
            sample(current, 4, true, 256);
        }
        expect(saved.Snapshot()).toEqual(round.Snapshot());
    });

    test('ARM keeps its cue past a nearby emitter and permits a stronger source inside the beam, dt ' + dt, () =>
    {
        const round = launch('arm');
        const other = source(round, 8.78, 7, { ...searching(20), ir: 10 });
        look(round, 0, dt, [other]);
        expect(round.homing).toBeNull();
        look(round, dt, dt, [other]);
        expect(round.SeekerState).toBe(eGuidanceState.Search);
        look(round, 2 * dt, dt, [source(round, 0), other]);
        expect(round.homing).toBe(2);
        look(round, 3 * dt, dt, [source(round, 0, 2, { ir: 1 }), other]);
        expect(round.mode).toBe(eGuidanceMode.Infrared);
        expect(round.homing).toBe(2);
        look(round, 4 * dt, dt, [source(round, 0), source(round, 6, 7, searching(2))]);
        expect(round.homing).toBe(7);
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
    });

    test.each([
        ['arm', eTubeSize.Standard, 7.5, 45], ['dual', eTubeSize.Standard, 7.5, 30],
        ['arm', eTubeSize.Medium, 5, 60], ['dual', eTubeSize.Medium, 5, 45],
        ['arm', eTubeSize.Heavy, 2.5, 90], ['dual', eTubeSize.Heavy, 2.5, 60],
    ] as const)('%s size %d widens only after local loss and narrows again after recovery, dt ' + dt,
        (type, size, fov, limit) =>
        {
            const round = launch(type, size);
            look(round, 0, dt, [source(round, fov + 0.02)], true);
            expect(round.homing).toBeNull();
            expect(round.SeekerState).toBe(eGuidanceState.Search);
            look(round, dt, dt, [source(round, fov - 0.02)], true);
            expect(round.homing).toBe(2);
            expect(round.SeekerState).toBe(eGuidanceState.Track);
            look(round, 2 * dt, dt, [source(round, -10)], true);
            expect(round.homing).toBeNull();
            expect(round.SeekerState).toBe(eGuidanceState.Memory);
            // Ship support can continue to update the computer through local loss.
            expect(round.GuidanceState).toBe(type === 'dual' ? eGuidanceState.Track : eGuidanceState.Memory);
            const restored = Torpedo.Restore(structuredClone(round.Snapshot()));
            const center = type === 'arm' ? fov - 0.02 : 0;
            look(restored, 3 * dt, dt, [source(restored, center - limit - 0.1)], true);
            expect(restored.homing).toBeNull();
            const onEdge = source(restored, center - limit + 0.1, 3);
            look(restored, 4 * dt, dt, [onEdge], true);
            expect(restored.homing).toBe(3);
            expect(restored.SeekerState).toBe(eGuidanceState.Track);
            look(restored, 5 * dt, dt, [source(restored, center)], true);
            expect(restored.homing).toBeNull();
        });
}

test('a passive head tries both channels in one window before a rate is available', () =>
{
    const restore = fitTestRound('arm', spec => ({ ...spec,
        seekerGeometry: { ...spec.seekerGeometry!, trackingRate_deg_s: 0.001 } }));
    try
    {
        const round = launch('arm');
        look(round, 0, 1, [source(round, 0)]);
        look(round, 1, 1, [source(round, 7, 2, { ir: 1 }), source(round, 9, 7, { ir: 10 })]);
        expect(round.homing).toBe(2);
        look(round, 2, 1, []);
        look(round, 3, 1, [source(round, 37, 2, { ir: 1 }), source(round, 55, 7, searching(10))]);
        expect(round.homing).toBe(2);
        expect(round.mode).toBe(eGuidanceMode.Infrared);
        look(round, 4, 1, [source(round, 37, 2, { ir: 1 }), source(round, 39, 7)]);
        expect(round.homing).toBe(7);
    }
    finally { restore(); }
});

test('a fitted head rejects impossible angular limits and non-finite rates', () =>
{
    const parts = resolveParts('test', 'arm', ROUND_PLANS.arm, TorpedoCatalogue.Size(eTubeSize.Standard));
    const assembly = new TorpedoAssembly(parts);
    for (const change of [{ fov_deg: 0 }, { fov_deg: 46 }, { gimbalLimit_deg: 181 },
        { fov_deg: NaN }, { gimbalLimit_deg: 91 }, { trackingRate_deg_s: Infinity }, { trackingRate_deg_s: -1 }])
    {
        const seeker = { ...parts.seeker!, geometry: { ...parts.seeker!.geometry, ...change } };
        expect(() => assembly.Assemble({ ...parts, seeker })).toThrow(/seeker geometry/i);
    }
});
