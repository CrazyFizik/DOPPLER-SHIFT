import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { createRng } from '../../../src/sim/rng';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { SearchSweep } from '../../../src/sim/sensors/radar/SearchSweep';
import { FireControlRadar } from '../../../src/sim/sensors/units/FireControlRadar';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { RadarVideo } from '../../../src/sim/sensors/radar/RadarVideo';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { FireControlBeam } from '../../../src/sim/sensors/radar/FireControlBeam';
import { eBroadcastRole, eObjectKind } from '../../../src/sim/sensors/enums';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at, illumination, REFERENCE_RCS, searching, duel } from '../../fixtures/sensors';




const SCAN = SensorTuning.radar.scan_s;
const T = Detection.Threshold(SensorTuning.radar.pfa);
/** Where the reference set sees the reference target half the time on a full frame. */
const R_REF = RadarEquation.SearchRange(REFERENCE_RADAR, SCAN, REFERENCE_RCS, Detection.ReferenceSnr);

test('Pd curve: 50 % at R_ref and about 83.8 % at 0.7 R_ref for the reference target', () => {
  const pd = (range: number) => Detection.Probability(RadarEquation.SearchSnrPerM2(REFERENCE_RADAR, range, SCAN) * REFERENCE_RCS, T);
  expect(pd(R_REF)).toBeCloseTo(0.5, 12);
  expect(pd(0.7 * R_REF)).toBeCloseTo(0.838, 3);
});

test('the search radar equation: 100 kW, 20 m², 150 K, 6 dB, a minute over the whole sky sees 1,000 m² at about 9,300 km', () => {
  const wholeSky = { ...RadarBlueprints.Search.nsr400L, elevation_deg: 90 };
  // R⁴ = P·A·T·σ / (4π · 4π · k·T_sys·L · SNR), worked by hand.
  const byHand = (1e5 * 20 * 60 * 1_000 / (16 * Math.PI ** 2 * 1.380649e-23 * 150 * 10 ** 0.6 * Detection.ReferenceSnr)) ** 0.25 / 1_000;
  expect(RadarEquation.SearchRange(wholeSky, 60, 1_000, Detection.ReferenceSnr)).toBeCloseTo(byHand, 6);
  expect(byHand).toBeGreaterThan(9_200);
  expect(byHand).toBeLessThan(9_450);
  // A frame k times longer sees k^(1/4) farther; the coated corvette in profile is 256 m².
  expect(RadarEquation.SearchRange(wholeSky, 960, 1_000, Detection.ReferenceSnr) / RadarEquation.SearchRange(wholeSky, 60, 1_000, Detection.ReferenceSnr)).toBeCloseTo(2, 10);
  expect(REFERENCE_RCS).toBeCloseTo(256, 6);
});

test('a noise excursion cannot give a zero-RCS flare a search plot or invalid display coordinates', () =>
{
  const radar = { ...RadarControls.Create(), on: true, range_km: 20_000 };
  const flare = at(2, 2_000, 0, { kind: eObjectKind.Flare, rcs: 0, ir: 1, aspectDependent: false });
  const log = new ObservationBuffer(1);
  // The first draw is 0.0000715, below Pfa. Noise may paint an anonymous return.
  const plots = SearchRadar.Scan(radar, at(1, 0, 0), [flare], emptyEnvironment(), 1, 1, createRng(14056), log);
  const draw = createRng(1);
  const paint = SearchSweep.Raw(radar, radar.sweep!, at(1, 0, 0), [flare], emptyEnvironment(), 1, 1, draw)
    .map(plot => RadarVideo.Paint(radar.spec, { x: 0, y: 0 }, plot, draw));
  for (const pos of paint) expect([pos.x, pos.y].every(Number.isFinite)).toBe(true);
  expect(plots.filter(plot => plot.objectId === flare.id)).toEqual([]);
  expect(log.Looks.some(look => look.Detected && look.Source === flare.id)).toBe(false);
});

test('a signal too small for finite inverse SNR cannot overflow the cross-range error', () =>
{
  const radar = { ...RadarControls.Create(), on: true, range_km: 20_000 };
  const target = at(2, 2_000, 0, { rcs: 1e-315, aspectDependent: false });
  const plots = SearchRadar.Scan(radar, at(1, 0, 0), [target], emptyEnvironment(), 1, 1, createRng(14056));
  expect(plots.every(plot => Number.isFinite(plot.errCross))).toBe(true);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(false);
});

test('only the ship contributes a search hit when a zero-RCS flare shares its cell', () =>
{
  const radar = { ...RadarControls.Create(), on: true, range_km: 20_000 };
  const ship = at(2, 2_000, 0);
  const flare = at(3, 2_000, 0, { kind: eObjectKind.Flare, rcs: 0, ir: 1, aspectDependent: false });
  const log = new ObservationBuffer(1);
  const plots = SearchRadar.Scan(radar, at(1, 0, 0), [flare, ship], emptyEnvironment(), 1, 1, createRng(14056), log);
  const hits = plots.filter(plot => plot.objectId !== null);
  expect(hits.map(plot => plot.objectId)).toEqual([ship.id]);
  expect([hits[0].pos.x, hits[0].pos.y, hits[0].range].every(Number.isFinite)).toBe(true);
  expect(log.Looks.filter(look => look.Detected && look.Source !== null).map(look => look.Source)).toEqual([ship.id]);
});

test.each([0.1, 10])('remove a charted return before resolving a cell, relative power %f', scale =>
{
  const radar = { ...RadarControls.Create(), on: true, range_km: 20_000 };
  const own = at(1, 0, 0);
  const ship = at(2, 2_000, 0, { aspectDependent: false });
  const beacon = at(3, 2_000, 0, {
    kind: eObjectKind.Beacon, broadcastRole: eBroadcastRole.Nav, rcs: ship.rcs * scale, aspectDependent: false,
  });
  const log = new ObservationBuffer(1);
  SearchRadar.Scan(radar, own, [beacon, ship], emptyEnvironment(), 1, 1, createRng(14056), log);
  const hits = log.Looks.filter(look => look.Detected && look.Source !== null);
  expect(hits.map(look => look.Source)).toEqual([ship.id]);
  const active = (other: typeof beacon) => FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own,
    [other, ship], { pos: ship.pos, uncertainty: 1 });
  expect(active(beacon)).toBe(ship.id);
  expect(active({ ...beacon, broadcastRole: undefined })).toBe(scale > 1 ? beacon.id : ship.id);
});

test('a target outside the Doppler passband gives a search miss and no folded image', () =>
{
  const radar = { ...RadarControls.Create(), on: true, range_km: 20_000 };
  const fast = { vel: { x: 100, y: 0 } };
  const log = new ObservationBuffer(1);
  SearchRadar.Scan(radar, at(1, 0, 0), [at(2, 2_000, 0, fast), at(3, 22_000, 0, fast)],
    emptyEnvironment(), 1, 1, createRng(14056), log, createRng(14056));
  expect(log.Looks.filter(look => look.Absorbed)).toEqual([]);
  expect(log.Looks.filter(look => look.Source === 2)).toMatchObject([{ Detected: false, Snr: 0 }]);
});

test('one receiver frame puts co-channel interference on the emitter bearing and a channel change removes it', () => {
  const emitter = at(2, 0, 20_000, { radar: { ...searching().radar!, band_GHz: REFERENCE_RADAR.emission.band_GHz }, rcs: 0 });
  // Fixed draws exercise the real detector and strobe generator without a statistical sample.
  const frame = (channel: number) => {
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, channel };
    return SearchSweep.Raw(radar, SearchRadar.Advance(radar, SCAN), at(1, 0, 0), [emitter], emptyEnvironment(), 1, SCAN, () => 0.25);
  };
  const sameChannel = frame(0);
  expect(sameChannel.length).toBeGreaterThan(0);
  expect(sameChannel.every(plot => plot.objectId === null)).toBe(true);
  for (const plot of sameChannel) expect(Math.abs(plot.bearing - Math.PI / 2)).toBeLessThan(REFERENCE_RADAR.beamWidth_deg * Math.PI / 180);
  expect(frame(1)).toEqual([]);
});

test('an unavailable search receiver produces neither echoes nor interference plots', () => {
  const radar = { ...RadarControls.Create(), on: true };
  const emitter = at(2, 0, 20_000, searching());
  const plots = SearchRadar.Scan(radar, at(1, 0, 0), [emitter], emptyEnvironment(), 0, SCAN, () => 0.25);
  expect(plots).toEqual([]);
  expect(radar.sweep).toBeNull();
});

test('one receiver frame loses an echo behind a noise jammer and paints its strobe', () => {
  const target = at(2, 25_000, 0);
  const jammer = at(3, 40_000, 0, { rcs: 0, jammer: 1 });
  const frame = (jamming: boolean) => {
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
    return SearchSweep.Raw(radar, SearchRadar.Advance(radar, SCAN), at(1, 0, 0), jamming ? [target, jammer] : [target], emptyEnvironment(), 1, SCAN, () => 0.25);
  };
  expect(frame(false).some(plot => plot.objectId === target.id)).toBe(true);
  const jammed = frame(true);
  expect(jammed.some(plot => plot.objectId === target.id)).toBe(false);
  expect(jammed.some(plot => plot.objectId === null)).toBe(true);
  const beam = REFERENCE_RADAR.beamWidth_deg * Math.PI / 180;
  expect(jammed.some(plot => Math.abs(plot.bearing) < beam)).toBe(true);
  expect(jammed.some(plot => Math.abs(plot.bearing) > beam)).toBe(true);
});

test('one receiver dwell resolves a DRFM reply at its false delay bearing and Doppler', () => {
  const target = at(2, 4_000, 0);
  const ghost = { key: 1_000_001, range_km: 1_000, bearing: 0.04, radial_kms: 0.5 };
  const dwell = (repeating: boolean) => SearchRadar.Scan({ ...RadarControls.Create(0, REFERENCE_RADAR), on: true },
    at(1, 0, 0), [{ ...target, drfm: repeating ? [ghost] : null }], emptyEnvironment(), 1, SIM_DT, () => 0.25);
  expect(dwell(false).some(plot => plot.objectId === ghost.key)).toBe(false);
  const plots = dwell(true);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(true);
  const falseEcho = plots.find(plot => plot.objectId === ghost.key)!;
  expect(falseEcho).toBeDefined();
  expect(falseEcho.range).toBeCloseTo(5_000, 8);
  expect(falseEcho.bearing).toBeCloseTo(0.04, 10);
  expect(falseEcho.radial).toBeCloseTo(0.5, 10);
});

test('fire control in standby produces no plots; a held contact is the only source of plots with search off', () => {
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true };
  const own = at(1, 0, 0);
  const contacts = [at(2, 4000, 500), at(3, 3000, 0, { radar: { power: 1, channel: 0, ...illumination() } })];
  const environment = emptyEnvironment();
  const random = createRng(5);
  const observe = (lockKey: number | null) => {
    const plots = [];
    for (let k = 0; k < SCAN / SIM_DT; k++) plots.push(...SearchRadar.Scan(radar, own, contacts, environment, 1, SIM_DT, random), ...FireControlRadar.Dwell(radar, own, contacts, SIM_DT, random, lockKey));
    return plots;
  };
  expect(observe(null)).toHaveLength(0);
  const lock = observe(2);
  expect(lock.length).toBeGreaterThan(20);
  expect(lock.every(plot => plot.objectId === 2)).toBe(true);
  expect(radar.phase).toBe(0);
  radar.fireControlOn = false;
  expect(observe(2)).toHaveLength(0);
  radar.on = true;
  expect(observe(null).some(plot => plot.objectId === 3)).toBe(true);
});

test('one MTI switch filters search and fire control independently on the same tick', () => {
  const own = at(1, 0, 0);
  const target = at(2, 5_000, 0);
  const environment = emptyEnvironment();
  environment.fields.push({ center: target.pos, radius_km: 1_000, vel: target.vel, clutterPerFrame: 0 });
  const sample = (search: boolean, fc: boolean, mti: boolean) => {
    const { player } = duel();
    applyOrder(player, { kind: 'radar', on: search });
    applyOrder(player, { kind: 'fireControl', on: fc });
    applyOrder(player, { kind: 'mti', on: mti });
    const radar = player.sensors.radar;
    radar.lockPhase = RadarControls.LockInterval_s(radar);
    return [...SearchRadar.Scan(radar, own, [target], environment, 1, SIM_DT, createRng(5)), ...FireControlRadar.Dwell(radar, own, [target], SIM_DT, createRng(6), target.id)]
      .filter(plot => plot.objectId === target.id);
  };
  expect(sample(true, false, false)).toHaveLength(1);
  expect(sample(true, false, true)).toHaveLength(0);
  const fcOnly = sample(false, true, false);
  expect(fcOnly).toHaveLength(1);
  expect(sample(false, true, true)).toHaveLength(0);
  const both = sample(true, true, false);
  expect(both).toHaveLength(2);
  expect(sample(true, true, true)).toHaveLength(0);
});

test('a LOCK searches our estimate of the target, not the target: outside that area nothing answers', () => {
  const own = at(1, 0, 0);
  const target = at(2, 4_000, 0);
  const lockPlots = (aim: { pos: { x: number; y: number }; uncertainty: number }) => {
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true };
    const random = createRng(9);
    const plots = [];
    for (let k = 0; k < 120 / SIM_DT; k++) plots.push(...FireControlRadar.Dwell(radar, own, [target], SIM_DT, random, target.id, aim));
    return plots.filter((plot) => plot.objectId === target.id).length;
  };
  // A good estimate: the dwell finds it. A wide one that still covers it: found, at a cost in SNR.
  expect(lockPlots({ pos: { x: 4_000, y: 30 }, uncertainty: 10 })).toBeGreaterThan(10);
  expect(lockPlots({ pos: { x: 4_000, y: 600 }, uncertainty: 500 })).toBeGreaterThan(10);
  // A virtual target that has drifted away from the real one: the beam looks at empty space.
  expect(lockPlots({ pos: { x: 4_000, y: 1_500 }, uncertainty: 100 })).toBe(0);
});

test('a bearing on the seam between two search arcs gets exactly one dwell', () => {
  expect(SearchSweep.InArc(0, -1, 1)).toBe(false);
  expect(SearchSweep.InArc(0, 0, 1)).toBe(true);
  expect(SearchSweep.InArc(0, 0, 0)).toBe(false);
  expect(SearchSweep.InArc(Math.PI, -Math.PI, .5)).toBe(true);
  expect(SearchSweep.InArc(Math.PI, .25, Math.PI - .25)).toBe(false);
  expect(SearchSweep.InArc(Math.PI, -Math.PI, 2 * Math.PI)).toBe(true);
});

test.each([500, 1000, 5000, 12000])('one minute at RANGE %i visits a fixed target once per crossing at either step', range => {
  const radar = { ...RadarControls.Create(), range_km: range, on: true };
  const own = at(1, 0, 0);
  const target = at(2, 200, 0, { rcs: 1e6 });
  const visits = (dt: number) => {
    const random = createRng(7);
    const environment = emptyEnvironment();
    radar.phase = 0;
    let count = 0;
    for (let i = 0; i < Math.round(60 / dt); i++) {
      const log = new ObservationBuffer((i + 1) * dt);
      SearchRadar.Scan(radar, own, [target], environment, 1, dt, random, log);
      count += log.Looks.filter(look => look.Source === target.id).length;
    }
    return { count, phase: radar.phase };
  };
  // A tick that sweeps the sky more than once gives one look for all of its turns.
  const crossings = Math.ceil(60 / RadarControls.Frame_s(radar));
  const coarse = visits(1);
  const fine = visits(SIM_DT);
  expect(fine.count).toBe(crossings);
  expect(coarse.count).toBe(Math.min(60, crossings));
  expect(coarse.phase).toBeCloseTo(fine.phase, 9);
});

test('in a chain of three echoes the strongest hides its neighbours, in any order and across the bearing seam', () =>
{
    // 3.5° apart in a beam of 6°: the ends do not reach each other, the middle one reaches both.
    const seen = (angle: number, order: number[], strengths: number[]) =>
    {
        const radar = { ...RadarControls.Create(0, { ...REFERENCE_RADAR, beamWidth_deg: 6 }), on: true };
        const targets = order.map((i, j) =>
        {
            const a = (angle + 3.5 * i) * Math.PI / 180;
            return at(10 * i + j, 4000 * Math.cos(a), 4000 * Math.sin(a), { rcs: strengths[i], aspectDependent: false });
        });
        return SearchRadar.Scan(radar, at(1, 0, 0), targets, emptyEnvironment(), 1, RadarControls.Frame_s(radar), () => 0.25)
            .map(plot => Math.floor(plot.objectId! / 10)).sort();
    };
    for (const angle of [0, 178])
        for (const order of [[0, 1, 2], [0, 2, 1], [1, 2, 0], [1, 0, 2], [2, 1, 0], [2, 0, 1]])
        {
            expect(seen(angle, order, [5_000, 4_000, 5_000])).toEqual([0, 2]);
            expect(seen(angle, order, [5_000, 6_000, 5_000])).toEqual([1]);
        }
});
