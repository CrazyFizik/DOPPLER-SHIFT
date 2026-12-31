import { expect, test } from 'vitest';
import { shadowed, type Environment, type SpaceObject } from '../../src/sim/environment';
import { classesInPlay, largeBodyDiameter, LARGE_BODIES } from '../../src/game/sandboxScene';
import { createRng } from '../../src/sim/rng';
import { eBroadcastRole, eCategory, eObjectKind, eTrackSource } from '../../src/sim/sensors/enums';
import { IdentityProfiles } from '../../src/sim/sensors/identity/IdentityProfiles';
import { LargeBodies } from '../../src/sim/LargeBodies';
import { ObservationBuffer } from '../../src/sim/sensors/ObservationBuffer';
import { EsmReceiver } from '../../src/sim/sensors/units/EsmReceiver';
import { Irst } from '../../src/sim/sensors/units/Irst';
import { PclReceiver } from '../../src/sim/sensors/units/PclReceiver';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { SearchSweep } from '../../src/sim/sensors/radar/SearchSweep';
import { SearchRadar } from '../../src/sim/sensors/units/SearchRadar';
import type { ISignature } from '../../src/sim/sensors/signals/Signature';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at, searching } from '../fixtures/sensors';

const BODY: SpaceObject = { id: 1500, kind: eObjectKind.Asteroid, pos: { x: 5_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 0, ir: 0, radius_km: 100 };

test('a shadow requires the interior of the disc on the finite path, in either direction', () =>
{
  const body = { ...BODY, pos: { x: 0, y: 0 }, radius_km: 5 };
  const blocks = (x: number, y: number, u: number, v: number): boolean =>
  {
    const a = { x, y }, b = { x: u, y: v };
    const blocked = shadowed([body], a, b);
    expect(shadowed([body], b, a)).toBe(blocked);
    return blocked;
  };
  expect(blocks(-10, 5, 10, 5)).toBe(false);
  expect(blocks(-10, 4.999, 10, 4.999)).toBe(true);
  expect(blocks(-6, -20, -6, 20)).toBe(false);
  expect(blocks(-8, 0, 0, 8)).toBe(false);
  expect(blocks(-7, 0, 0, 7)).toBe(true);
  expect(blocks(3, 4, 6, 8)).toBe(false);
  expect(blocks(3, 3, 3, 3)).toBe(true);
  const source = { ...BODY, id: body.id + 1 };
  expect(shadowed([source, body], source.pos, body.pos, source.id, body.id)).toBe(false);
  expect(shadowed([source, body], source.pos, body.pos, source.id)).toBe(true);
});

function environment(objects: SpaceObject[] = [], fields: Environment['fields'] = []): Environment
{
  return { fields, objects, nextId: 2000 };
}

test('large bodies: class shares within their binomial interval, sizes inside a class by its slope', () =>
{
  const random = createRng(11);
  const count = 20_000;
  const sizes = Array.from({ length: count }, () => largeBodyDiameter(random));
  const inPlay = classesInPlay();
  const total = inPlay.reduce((sum, sizeClass) => sum + sizeClass.share, 0);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(Math.max(...inPlay.map((sizeClass) => sizeClass.to_km)));
  expect(classesInPlay(0b101).map((sizeClass) => sizeClass.from_km)).toEqual([LARGE_BODIES.classes[0].from_km, LARGE_BODIES.classes[2].from_km]);
  for (const sizeClass of inPlay)
  {
    const inside = sizes.filter((d) => d >= sizeClass.from_km && d < sizeClass.to_km).sort((a, b) => a - b);
    const p = sizeClass.share / total;
    expect(Math.abs(inside.length - count * p)).toBeLessThanOrEqual(4 * Math.sqrt(count * p * (1 - p)));
    // The class median from the inverse CDF of dN/dD ∝ D^−slope.
    const k = 1 - sizeClass.slope;
    const median = ((sizeClass.from_km ** k + sizeClass.to_km ** k) / 2) ** (1 / k);
    const measured = inside[Math.floor(inside.length / 2)];
    expect(Math.abs(measured - median) / median).toBeLessThan(0.05);
  }
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(0.2);
});

/** Every sensor's looks at source 2 from an observer at the origin, over many frames. */
function looksAt(target: ISignature, env: Environment): Record<eTrackSource, number>
{
  const own = at(1, 0, 0, { heading: Math.PI });
  const bodies = env.objects.filter((object) => object.radius_km !== undefined);
  const log = new ObservationBuffer(0);
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const random = createRng(9);
  for (let k = 0; k < 20; k++)
  {
    SearchRadar.Scan(radar, own, [target], env, 1, RadarControls.Frame_s(radar), random, log);
    EsmReceiver.Receive(own, [target], 1, random, log, bodies);
    Irst.Receive(own, [target], 1, random, log, bodies);
    const illuminator = at(9, 0, -3_000, { ...searching(), broadcastRole: eBroadcastRole.Nav });
    PclReceiver.Receive(own, [illuminator, target], 1, illuminator.radar!.frame_s, random, [], 0, undefined, log, bodies);
  }
  const counts = { [eTrackSource.Radar]: 0, [eTrackSource.Passive]: 0, [eTrackSource.Esm]: 0, [eTrackSource.Infrared]: 0 };
  for (const look of log.Looks) if (look.Source === 2) counts[look.Sensor]++;
  return counts;
}

test('a source behind a large body gives no look to any sensor, and looks again once the line clears', () =>
{
  const emitting = { ...searching(), ir: 1 };
  const hidden = looksAt(at(2, 9_000, 0, emitting), environment([BODY]));
  expect(hidden).toEqual({ [eTrackSource.Radar]: 0, [eTrackSource.Passive]: 0, [eTrackSource.Esm]: 0, [eTrackSource.Infrared]: 0 });
  const clear = looksAt(at(2, 9_000, 600, emitting), environment([BODY]));
  for (const sensor of [eTrackSource.Radar, eTrackSource.Passive, eTrackSource.Esm, eTrackSource.Infrared])
  {
    expect(clear[sensor]).toBeGreaterThan(0);
  }
});

test('the shadow of a body excludes radar interference and jamming from the looks and from the raw video', () =>
{
    const own = at(1, 0, 0);
    const target = at(2, 3_000, 0);
    const noise = at(3, 8_000, 0, { ...searching(), jammer: 1 });
    const sample = (objects: SpaceObject[], others: ISignature[]) =>
    {
        const env = environment(objects);
        const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, channel: noise.radar!.channel };
        const log = new ObservationBuffer(0);
        const random = createRng(9);
        SearchRadar.Scan(radar, own, [target, ...others], env, 1, RadarControls.Frame_s(radar), random, log);
        return {
            signal: log.Looks.find(look => look.Source === 2)!.Snr,
            falsePlots: SearchSweep.Raw(radar, radar.sweep!, own, others, env, 1, RadarControls.Frame_s(radar), random).length,
        };
    };
    const quiet = sample([BODY], []);
    const noisy = sample([], [noise]);
    expect(noisy.signal).toBeLessThan(quiet.signal);
    expect(noisy.falsePlots).toBeGreaterThan(quiet.falsePlots);
    expect(sample([BODY], [noise])).toEqual(quiet);
});

test('debris masking: a source in a field is looked at a lower SNR; MTI clears it outside the notch and loses it inside', () =>
{
  const field = { center: { x: 20_000, y: 0 }, radius_km: 1_000, vel: { x: 0.3, y: 0 }, clutterPerFrame: 30 };
  const snrOf = (target: ISignature, mti: boolean, fields = [field]) =>
  {
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, mti };
    const log = new ObservationBuffer(0);
    const random = createRng(2);
    const looks = [];
    for (let k = 0; k < 200; k++)
    {
      SearchRadar.Scan(radar, at(1, 0, 0), [target], environment([], fields), 1, RadarControls.Frame_s(radar), random, log);
    }
    for (const look of log.Looks) if (look.Source === 2) looks.push(look);
    return looks;
  };
  const withField = at(2, 20_000, 0, { vel: { x: 0.3, y: 0 } });
  const open = snrOf(withField, false, [])[0].Snr;
  const masked = snrOf(withField, false);
  expect(masked[0].Snr).toBeLessThan(open / 1.2);
  // MTI: a source outside the notch is seen as in open space; one at the field's speed is cancelled.
  const crossing = at(2, 20_000, 0, { vel: { x: -1, y: 0 } });
  expect(snrOf(crossing, true)[0].Snr).toBeCloseTo(snrOf(crossing, false, [])[0].Snr, 9);
  const notched = snrOf(withField, true);
  expect(notched.length).toBe(200);
  expect(notched.filter((look) => look.Detected).length).toBe(0);
  expect(masked.filter((look) => look.Detected).length).toBeGreaterThan(0);
});

test('the Rock hypothesis spans the cross-sections of every body size in play', () => {
  const rock = IdentityProfiles.Build().find((hypothesis) => hypothesis.category === eCategory.Rock)!;
  const span = rock.rcs as { lo: number; hi: number };
  const random = createRng(11);
  for (let i = 0; i < 500; i++) {
    const rcs = Math.log(LargeBodies.CrossSection(largeBodyDiameter(random)));
    expect(rcs).toBeGreaterThanOrEqual(span.lo - 1e-9);
    expect(rcs).toBeLessThanOrEqual(span.hi + 1e-9);
  }
});
