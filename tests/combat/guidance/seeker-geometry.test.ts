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

function launch(type: TorpedoType, size = eTubeSize.Standard, angle = 0)
{
    return Torpedo.Launch(4, {
        ownerId: 1, launchNumber: 1, trackNumber: 11, type, size,
        launched: 0, pos: zero, vel: zero, aim: type === 'cmd' ? { pos: cue, vel: zero, time: 0 } : direction(angle),
    });
}

function source(round: Torpedo, angle: number, id = 2, signal: Partial<ISignature> = searching())
{
    const pos = add(round.pos, fromAngle(angle * Math.PI / 180, 400));
    return at(id, pos.x, pos.y, signal);
}

function look(round: Torpedo, time: number, dt: number, signatures: ISignature[])
{
    round.AdvanceFlight(time, dt);
    expect(round.Update(time, dt, { signatures, beam: null, update: null }, empty, noDraw)).toBeNull();
}

const deg = Math.PI / 180;

/** Place the illuminator independently of the round. A beam is the only input from the launcher. */
function receive(round: Torpedo, time: number, dt: number, angle: number | null, beamBearing?: number)
{
    round.AdvanceFlight(time, dt);
    const signatures = angle === null ? [] : [source(round, angle, 2, { ...searching(), rcs: 1024, aspectDependent: false })];
    const target = signatures[0]?.pos ?? add(round.pos, { x: 400, y: 0 });
    const beam = beamBearing === undefined ? null : {
        from: add(target, fromAngle(beamBearing * deg, -4000)), bearing: beamBearing * deg, halfWidth: 0.01,
        illuminated: 2, transmitter: RadarBlueprints.FireControl.fcr200Ku, effectiveness: 1,
    };
    expect(round.Update(time, dt, { signatures, update: null, beam }, empty, noDraw)).toBeNull();
    expect(round.LastShipUpdate).toBeNull();
}

for (const dt of [1, 1 / 60])
{
    test.each(['arm', 'dual', 'sarh'] as const)('%s starts on the release cue even with a different velocity and return, dt ' + dt, type =>
    {
        const round = Torpedo.Launch(4, { ownerId: 1, launchNumber: 1, trackNumber: 11, type, size: eTubeSize.Standard,
            launched: 0, pos: zero, vel: { x: -3, y: -1 }, aim: direction(31 * deg) });
        receive(round, 0, dt, 34, type === 'arm' ? undefined : 55);
        expect(round.homing).toBe(2);
        expect(round.aim.bearing?.Angle_rad).toBeCloseTo(34 * deg, 10);
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
        expect(round.vel).toEqual({ x: -3, y: -1 });
    });

    test('a restored search retains its sector despite a displaced illuminator, dt ' + dt, () =>
    {
        const round = launch('dual');
        for (let tick = 0; tick <= 2 / dt; tick++) receive(round, tick * dt, dt, null, 18);
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
        const saved = structuredClone(round.Snapshot());
        const restored = Torpedo.Restore(saved);
        for (let tick = 1; tick <= 1 / dt; tick++)
        {
            for (const current of [round, restored]) receive(current, 2 + tick * dt, dt, -24, 18);
            expect(restored.Snapshot()).toStrictEqual(round.Snapshot());
        }
        expect(restored.homing).toBe(2);
        expect(restored.aim.bearing?.Angle_rad).toBeCloseTo(-24 * deg, 9);
    });

    test('ARM cannot walk its mechanical stops around the circle with a steady track, dt ' + dt, () =>
    {
        const round = launch('arm');
        for (let tick = 0; tick <= 11 / dt; tick++)
        {
            const offset = 5 * tick * dt;
            receive(round, tick * dt, dt, offset);
            if (offset <= 45) expect(round.homing).toBe(2);
            expect(Math.abs(round.aim.bearing!.Angle_rad)).toBeLessThanOrEqual(45 * deg);
        }
        expect(round.homing).toBeNull();
        expect(round.SeekerState).toBe(eGuidanceState.Memory);
    });

    test.each(['arm', 'sarh', 'dual'] as const)('%s keeps a local track across the wrap beyond one field, dt ' + dt, type =>
    {
        const round = launch(type, eTubeSize.Standard, 179 * deg);
        const cue = type === 'arm' ? undefined : 179;
        receive(round, 0, dt, 179, cue);
        expect(round.homing).toBe(2);
        receive(round, dt, dt, -169, cue);
        expect(round.homing).toBe(2);
        expect(round.aim.bearing?.Angle_rad).toBeCloseTo(-169 * deg, 10);
        expect(round.aim.bearing?.Rate_rad_s).toBeCloseTo(12 * deg / dt, 9);
    });

    test.each(['arm', 'dual'] as const)('%s searches both sides before any local fix, dt ' + dt, type =>
    {
        for (const offset of [12, -12])
        {
            const round = launch(type);
            const ship = type === 'arm' ? undefined : 0;
            receive(round, 0, dt, offset, ship);
            expect(round.homing).toBeNull();
            for (let tick = 1; tick <= 4 / dt; tick++) receive(round, tick * dt, dt, offset, ship);
            expect(round.homing).toBe(2);
            expect(round.aim.bearing?.Angle_rad).toBeCloseTo(offset * deg, 10);
            if (type === 'dual') expect(round.mode).toBe(eGuidanceMode.SemiActive);
        }
    });

    test('SARH holds its last field with no echo, tracks reflected energy and never follows beam azimuth, dt ' + dt, () =>
    {
        const round = launch('sarh');
        for (let tick = 0; tick <= 4 / dt; tick++) receive(round, tick * dt, dt, 12, 0);
        expect(round.homing).toBeNull();
        receive(round, 4 + dt, dt, 12, 12);
        expect(round.homing).toBeNull();
        expect(round.aim).toEqual(direction(0));
        receive(round, 4 + 2 * dt, dt, 4, -22);
        expect(round.homing).toBe(2);
        receive(round, 4 + 3 * dt, dt, 12, -22);
        expect(round.homing).toBe(2);
        expect(round.aim.bearing?.Angle_rad).toBeCloseTo(12 * deg, 10);
        for (let tick = 1; tick <= 3 / dt; tick++) receive(round, 4 + (3 + tick) * dt, dt, 42, 42);
        expect(round.homing).toBeNull();
        expect(round.SeekerState).toBe(eGuidanceState.Memory);
    });

    test('DUAL can still receive the original echo after the ship bearing has moved, dt ' + dt, () =>
    {
        const round = launch('dual');
        for (let tick = 0; tick <= 2 / dt; tick++) receive(round, tick * dt, dt, null, 9 * tick * dt);
        expect(round.homing).toBeNull();
        expect(round.aim).toEqual(direction(0));
        for (let tick = 1; tick <= 5 / dt; tick++) receive(round, 2 + tick * dt, dt, -1, 18);
        expect(round.homing).toBe(2);
        expect(round.mode).toBe(eGuidanceMode.SemiActive);
        expect(round.aim.bearing?.Angle_rad).toBeCloseTo(-deg, 9);
    });

    test.each([['sarh', true], ['dual', true], ['dual', false]] as const)(
        '%s follows stronger chaff out of the hull field, illumination %s, dt ' + dt, (type, illuminated) =>
        {
            const round = launch(type);
            function echo(tick: number, angle: number, crossSection: number, halfWidth = 0.04)
            {
                round.AdvanceFlight(tick * dt, dt);
                const signatures = [
                    source(round, 0, 2, { rcs: 512, aspectDependent: false }),
                    source(round, angle, 3, { kind: eObjectKind.Chaff, rcs: crossSection, aspectDependent: false }),
                ];
                // The round is near the cloud. Its angular separation is smaller at the illuminator.
                const beam = illuminated ? { from: add(round.pos, { x: -6000, y: 0 }), bearing: 0, halfWidth,
                    illuminated: 2, transmitter: RadarBlueprints.FireControl.fcr200Ku, effectiveness: 1 } : null;
                round.Update(tick * dt, dt, { signatures, update: null, beam }, empty, noDraw);
                expect(round.mode).toBe(illuminated ? eGuidanceMode.SemiActive : eGuidanceMode.Active);
                return round.homing;
            }
            expect(echo(0, 10, 4096)).toBe(2); // Outside the release field.
            expect(echo(1, 10, 4096)).toBe(2); // Still outside the held field.
            expect(echo(2, 5, 64)).toBe(2); // Inside, but weaker.
            expect(echo(3, 5, 4096, 0.001)).toBe(illuminated ? 2 : 3);
            if (!illuminated) expect(round.aim.bearing?.Rate_rad_s).toBeNull();
            expect(echo(4, 5, 4096)).toBe(3);
            if (illuminated) expect(round.aim.bearing?.Rate_rad_s).toBeNull();
            // Once the field has moved with the cloud, even a brighter hull behind it cannot pull it back.
            expect(echo(5, 17, 256)).toBe(3);
            expect(round.aim.bearing?.Angle_rad).toBeCloseTo(17 * deg, 9);
            expect(round.aim.bearing?.Rate_rad_s).toBeCloseTo(12 * deg / dt, 9);
            expect(echo(6, 31, 4096)).toBeNull();
            expect(round.SeekerState).toBe(eGuidanceState.Memory);
            // The beam still illuminates the hull. Only DUAL can search outside the last field.
            expect(echo(7, 31, 4096)).toBe(type === 'sarh' ? null : 2);
            if (type === 'sarh')
            {
                receive(round, 8 * dt, dt, 0, 0);
                expect(round.homing).toBeNull();
                // A real echo returning to the held field recovers SARH even at a different beam azimuth.
                receive(round, 9 * dt, dt, 14, -20);
                expect(round.homing).toBe(2);
                expect(round.aim.bearing?.Angle_rad).toBeCloseTo(14 * deg, 10);
            }
            expect(round.aim.bearing?.Rate_rad_s).toBeNull();
        });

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

    test('ARM holds a detected source against a neighbour outside its moving field, dt ' + dt, () =>
    {
        const round = launch('arm');
        const other = source(round, 8.78, 7, { ...searching(20), ir: 10 });
        look(round, 0, dt, [source(round, 0), other]);
        expect(round.homing).toBe(2);
        look(round, dt, dt, [source(round, 0), other]);
        expect(round.homing).toBe(2);
        look(round, 2 * dt, dt, [source(round, 0), other]);
        expect(round.homing).toBe(2);
        look(round, 3 * dt, dt, [source(round, 0, 2, { ir: 1 }), other]);
        expect(round.mode).toBe(eGuidanceMode.Infrared);
        expect(round.homing).toBe(2);
        look(round, 4 * dt, dt, [source(round, 0), source(round, 6, 7, searching(2))]);
        expect(round.homing).toBe(7);
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
    });

    test('a silent source cannot point ARM at a neighbour outside the last field, dt ' + dt, () =>
    {
        const round = launch('arm');
        look(round, 0, dt, [source(round, 0)]);
        look(round, dt, dt, [source(round, 20, 2, {}), source(round, 21, 3)]);
        expect(round.homing).toBeNull();
        expect(round.SeekerState).toBe(eGuidanceState.Memory);
        look(round, 2 * dt, dt, [source(round, 21, 3)]);
        expect(round.homing).toBe(3);
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
    });

    test.each([
        ['arm', eTubeSize.Standard, 7.5, 45], ['dual', eTubeSize.Standard, 7.5, 30],
        ['arm', eTubeSize.Medium, 5, 60], ['dual', eTubeSize.Medium, 5, 45],
        ['arm', eTubeSize.Heavy, 2.5, 90], ['dual', eTubeSize.Heavy, 2.5, 60],
    ] as const)('%s size %d searches from release and keeps both mechanical stops on recovery, dt ' + dt,
        (type, size, fov, limit) =>
        {
            const round = launch(type, size);
            look(round, 0, dt, [source(round, fov + 0.02)]);
            expect(round.homing).toBeNull();
            expect(round.SeekerState).toBe(eGuidanceState.Search);
            look(round, dt, dt, [source(round, limit - 0.1)]);
            expect(round.homing).toBe(2);
            expect(round.SeekerState).toBe(eGuidanceState.Track);
            // Visible in the previous field, but the antenna cannot follow it past the stop.
            look(round, 2 * dt, dt, [source(round, limit + 0.1)]);
            expect(round.homing).toBeNull();
            expect(round.SeekerState).toBe(eGuidanceState.Memory);
            expect(round.GuidanceState).toBe(eGuidanceState.Memory);
            expect(round.LastShipUpdate).toBeNull();
            const restored = Torpedo.Restore(structuredClone(round.Snapshot()));
            look(restored, 3 * dt, dt, [source(restored, -limit - 0.1)]);
            expect(restored.homing).toBeNull();
            const onEdge = source(restored, -limit + 0.1, 3);
            look(restored, 4 * dt, dt, [onEdge]);
            expect(restored.homing).toBe(3);
            expect(restored.SeekerState).toBe(eGuidanceState.Track);
            look(restored, 5 * dt, dt, [source(restored, 0)]);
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
