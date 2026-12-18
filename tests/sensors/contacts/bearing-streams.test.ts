import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { sightingPicture } from '../picture/fixture';
import { eEmitterKind, eObservationChannel, eTrackStatus } from '../../../src/sim/sensors/enums';
import { LookLog } from '../../../src/sim/sensors/Look';
import { createIrstMemory, esmCell, irCell, stepEsm, stepInfrared } from '../../../src/sim/sensors/passive';
import { RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { esmPowerOf } from '../../../src/sim/sensors/radarEquation';
import { type Signature } from '../../../src/sim/sensors/signature';
import { at } from '../../fixtures/sensors';

const own = at(1, 0, 0);
const radiating = (id: number, x: number, y: number, vy = 0) => at(id, x, y, {
    vel: { x: 0, y: vy },
    ir: 1, transmissions: [{ kind: eEmitterKind.Radar, power: esmPowerOf(RADARS.mr25, false),
        params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

/** Step the receivers with independent streams and feed the same looks to the live picture. */
function receivers(irSeed = 71, pictureSeed = irSeed)
{
    const infrared = createRng(irSeed);
    const esm = createRng(72);
    const memory = createIrstMemory();
    const picture = sightingPicture(pictureSeed);
    const references = new Set<number>();
    let peak = 0;

    function sample(time: number, targets: Signature[], mode: 'ir' | 'esm' | 'both')
    {
        const log = new LookLog(time);
        log.Configure(eObservationChannel.Esm, esmCell());
        log.Configure(eObservationChannel.Infrared, irCell());
        if (mode !== 'ir') stepEsm(own, targets, 1, esm, log);
        if (mode !== 'esm') stepInfrared(own, targets, 1, infrared, memory, log);
        picture.Integrate(log.Looks, time, own, id => targets.find(t => t.id === id));
        const held = picture.Contacts.filter(c => c.Status === eTrackStatus.Confirmed);
        for (const c of held) references.add(c.Reference);
        peak = Math.max(peak, picture.Contacts.filter(c => c.Status !== eTrackStatus.Lost).length);
        return held;
    }

    return { sample, references, get peak() { return peak; } };
}

const modes = ['ir', 'esm', 'both'] as const;

// At 0.9 of an ESM cell the same pair is sometimes unresolved by ESM. Preserve both outcomes
// while keeping the receiver streams identical. The picture owns the independent resolution draw.
test.each(modes)('the %s receiver holds a 100 km close pass without a fan of replacement contacts', mode =>
{
    const run = receivers();
    for (let t = 1; t <= 900; t++)
    {
        const held = run.sample(t, [radiating(2, 100, -1500 + 3 * t, 3)], mode);
        if (t === 900) expect(held).toHaveLength(1);
    }
    expect(run.references.size).toBe(1);
    expect(run.peak).toBeLessThanOrEqual(2);
});
