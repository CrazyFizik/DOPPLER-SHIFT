import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { sightingPicture } from '../picture/fixture';
import { eObservationChannel, eTrackStatus } from '../../../src/sim/sensors/enums';
import { GhostSource } from '../../../src/sim/sensors/GhostSource';
import { createRadar, falseDensity, inArc, searchCell, searchFalseLaws, setRadarRange, stepRadar } from '../../../src/sim/sensors/radar';
import { thresholdFor, type Signature } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { at, searching } from '../../fixtures/sensors';
import { fix, frame, OWN, point } from './sample-looks';

const threshold = thresholdFor(SENSOR_TUNING.radar.pfa);

function weakSample(picture: SightingPicture, time: number, ids: (number | null)[]): void
{
    const log = frame(time);
    const subject = point(1_000);
    log.Configure(eObservationChannel.Search, { Revisit_s: 1, Range_km: 2, Bearing_rad: 0.02, Radial_kms: 0.8 }, () => 1e-5);
    for (const id of ids) fix(log, id, subject, { snr: 3, amplitude: threshold + 4, perRcs: 1, refinement: 0.02 });
    picture.Integrate(log.Looks, time, OWN, () => subject);
}

test('a lone weak observation expires before publication', () =>
{
    const picture = sightingPicture(1);
    weakSample(picture, 0, [77]);
    expect(picture.Contacts).toHaveLength(1);
    expect(picture.Contacts[0].Number).toBe(0);
    expect(picture.Records).toHaveLength(0);
    for (let t = 1; t <= 10; t++) picture.Integrate([], t, OWN, () => undefined);
    expect(picture.Contacts).toHaveLength(0);
    expect(picture.Records).toHaveLength(0);
});

test('keyed ghost and real observations take the same path to confirmation', () =>
{
    function run(id: number)
    {
        const picture = sightingPicture(1);
        const history = [];
        for (let t = 0; t <= 4; t++)
        {
            weakSample(picture, t, [id]);
            expect(picture.Contacts).toHaveLength(1);
            const [c] = picture.Contacts;
            history.push({ status: c.Status, estimate: c.SampleAt(t, true), number: c.Number });
        }
        expect(picture.Contacts[0].Status).toBe(eTrackStatus.Confirmed);
        return history;
    }
    expect(run(-77)).toEqual(run(77));
});

function replay(targets: Signature[], range?: number)
{
    const own = at(1, 0, 0);
    const env = emptyEnvironment();
    const radar = createRadar();
    radar.on = true;
    if (range !== undefined) setRadarRange(radar, range);
    const picture = sightingPicture(8);
    const ghosts = new GhostSource(eObservationChannel.Search, 1);
    const random = createRng(2);
    const ghostRandom = createRng(7);
    const references = new Set<number>();
    for (let t = 1; t <= 1_800; t++)
    {
        const log = frame(t);
        log.Configure(eObservationChannel.Search, searchCell(radar),
            plot => 'pos' in plot ? falseDensity(radar, own, targets, env, plot.pos) : 0);
        stepRadar(radar, own, targets, env, 1, 1, random, log, ghostRandom);
        const sweep = radar.sweep;
        if (sweep)
        {
            const laws = searchFalseLaws(radar, own, targets, env, 1, ghostRandom);
            ghosts.Observe(log, 0, own, laws, bearing => inArc(bearing, sweep.from, sweep.swept), ghostRandom);
        }
        picture.Integrate(log.Looks, t, own, id => targets.find(s => s.id === id) ?? ghosts.State(id, t));
        for (const c of picture.Contacts)
        {
            if (c.Status === eTrackStatus.Confirmed && (range === undefined || c.Source === 2)) references.add(c.Reference);
        }
    }
    return { picture, references };
}

test('the empty co-channel scene confirms at most one ghost in 1,800 seconds', () =>
{
    const emitters = Array.from({ length: 6 }, (_, i) => at(10 + i,
        20_000 * Math.cos(i), 20_000 * Math.sin(i), { ...searching(), rcs: 0 }));
    expect(replay(emitters).references.size).toBeLessThanOrEqual(1);
});
