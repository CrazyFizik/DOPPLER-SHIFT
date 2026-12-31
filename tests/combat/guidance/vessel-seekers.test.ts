import { expect, test } from 'vitest';
import { at } from '../../fixtures/sensors';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { eEmitterKind, eObjectKind } from '../../../src/sim/sensors/enums';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import type { Illumination } from '../../../src/sim/weapons/torpedo/Seeker';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';

const zero = { x: 0, y: 0 };
const range = 30;
const seeker = TORPEDOES.dual.seeker.active!;
const transmitter = { peakPower_kW: seeker.peakPower_kW, aperture_m2: seeker.aperture_m2, emission: seeker.emission };
const emission = {
    kind: eEmitterKind.Seeker, power: RadarEquation.EsmPowerOf(transmitter, false),
    params: { carrier_GHz: seeker.emission.band_GHz, prf_kHz: seeker.emission.prf_kHz, pulse_us: seeker.emission.pulse_us },
    boresight: { receiverId: 4, power: RadarEquation.EsmPowerOf(transmitter, true) },
};
const beam: Illumination = {
    from: { x: -200, y: 0 }, bearing: 0, halfWidth: .1,
    illuminated: 7, transmitter: RadarBlueprints.FireControl.fcr200Ku, effectiveness: 1,
};

function echo(extra: Partial<ISignature> = {})
{
    return at(7, range, 0, {
        kind: eObjectKind.Torpedo, ownerId: 2, aspectDependent: false, rcs: TORPEDOES.dual.rcs,
        ...extra,
    });
}

function sample(type: 'arm' | 'dual', signatures: ISignature[], dt: number, illumination: Illumination | null = null)
{
    const round = Torpedo.Launch(4, {
        ownerId: 1, launchNumber: 1, trackNumber: 8, type, size: eTubeSize.Standard,
        launched: 0, pos: zero, vel: zero, aim: { bearing: { Angle_rad: 0, Rate_rad_s: null }, time: 0 },
    });
    round.AdvanceFlight(0, dt);
    round.Update(0, dt, { signatures, beam: illumination, update: null }, { ships: [], objects: [] },
        () => { throw new Error('No fuse roll at release'); });
    return round;
}

for (const dt of [1, 1 / 60])
{
    test.each([false, true])('radar accepts the same return from either vessel at dt ' + dt + ', illuminated %s', supported =>
    {
        const illumination = supported ? beam : null;
        const ship = sample('dual', [echo({ kind: eObjectKind.Ship })], dt, illumination);
        const other = sample('dual', [echo()], dt, illumination);
        expect(ship.homing).toBe(7);
        expect(other.homing).toBe(7);
        expect(other.mode).toBe(illumination ? eGuidanceMode.SemiActive : eGuidanceMode.Active);
        expect(other.aim).toEqual(ship.aim);
    });

    test('ARM follows a radiating seeker, or its plume when silent, at dt ' + dt, () =>
    {
        const rf = sample('arm', [echo({ transmissions: [emission], ir: TORPEDOES.dual.ir })], dt);
        expect(rf.homing).toBe(7);
        expect(rf.mode).toBe(eGuidanceMode.AntiRadiation);
        expect(rf.aim.bearing?.Angle_rad).toBe(0);
        expect(rf.RangeHeld).toBe(false);
        const ir = sample('arm', [echo({ ir: TORPEDOES.dual.ir })], dt);
        expect(ir.homing).toBe(7);
        expect(ir.mode).toBe(eGuidanceMode.Infrared);
        expect(ir.aim.bearing?.Radial_kms).toBeUndefined();
        expect(sample('arm', [echo()], dt).homing).toBeNull();
    });

    test.each(['arm', 'dual'] as const)('%s excludes self and launcher but can select another round from the same bay at dt ' + dt, type =>
    {
        const own = echo({ id: 4, ownerId: 1, ir: 5, rcs: 100 });
        const ship = echo({ id: 1, kind: eObjectKind.Ship, ir: 5, rcs: 100 });
        const neighbour = echo({ ownerId: 1, ir: TORPEDOES.dual.ir });
        expect(sample(type, [own, ship], dt).homing).toBeNull();
        expect(sample(type, [own, ship, neighbour], dt).homing).toBe(7);
        const outside = { ...neighbour, pos: { x: 0, y: range } };
        expect(sample(type, [outside], dt).homing).toBeNull();
    });
}
