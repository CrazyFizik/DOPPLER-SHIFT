import { expect, onTestFinished, test } from 'vitest';
import { bearingColor, CONTACT_COLORS, drawTracks, SOURCE_COLORS } from '../src/render/tracks';
import { RWR_COLORS } from '../src/render/receiverWarning';
import { MISSION_COLOR } from '../src/render/missionMarks';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { contactRows } from '../src/ui/hud';
import { SIM_DT } from '../src/sim/clock';
import { createRng } from '../src/sim/rng';
import { emptyEnvironment } from '../src/sim/ship/encounter';
import { applyOrder } from '../src/sim/ship/spaceShip';
import { createIrstMemory, stepEsm, stepInfrared } from '../src/sim/sensors/passive';
import { createRadar, stepRadar, lockInterval, type RadarPlot } from '../src/sim/sensors/radar';
import { detectionProbability, esmSnr, SNR_REF, thresholdFor } from '../src/sim/sensors/signature';
import { esmPowerOf, searchRange, searchSnrPerM2 } from '../src/sim/sensors/radarEquation';
import { RADARS } from '../src/sim/sensors/radarBlueprints';
import { createTracker, updateTracker } from '../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { REFERENCE_RADAR } from './fixtures/radar';
import { at, illumination, REFERENCE_RCS, searching, duel } from './fixtures/sensors';
import { eShipTypeCode, eSide, eRelation, eFleetClass } from '../src/sim/ship/enums';
import { eBearingFilter, eRangeSensor, eObjectKind, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';


const SCAN = SENSOR_TUNING.radar.scan_s;
const T = thresholdFor(SENSOR_TUNING.radar.pfa);
/** Where the reference set sees the reference target half the time on a full frame. */
const R_REF = searchRange(REFERENCE_RADAR, SCAN, REFERENCE_RCS, SNR_REF);

test('Pd curve: 50 % at R_ref and about 83.8 % at 0.7 R_ref for the reference target (§10.1)', () => {
  const pd = (range: number) => detectionProbability(searchSnrPerM2(REFERENCE_RADAR, range, SCAN) * REFERENCE_RCS, T);
  expect(pd(R_REF)).toBeCloseTo(0.5, 12);
  expect(pd(0.7 * R_REF)).toBeCloseTo(0.838, 3);
});

test('the search radar equation: 600 kW, 6 m², 150 K, 6 dB, a minute over the whole sky sees 1,000 m² at about 10,800 km', () => {
  const wholeSky = { ...RADARS.mr25, elevation_deg: 90 };
  // R⁴ = P·A·T·σ / (4π · 4π · k·T_sys·L · SNR), worked by hand.
  const byHand = (6e5 * 6 * 60 * 1_000 / (16 * Math.PI ** 2 * 1.380649e-23 * 150 * 10 ** 0.6 * SNR_REF)) ** 0.25 / 1_000;
  expect(searchRange(wholeSky, 60, 1_000, SNR_REF)).toBeCloseTo(byHand, 6);
  expect(byHand).toBeGreaterThan(10_700);
  expect(byHand).toBeLessThan(10_900);
  // A frame k times longer sees k^(1/4) farther; the coated corvette in profile is 256 m².
  expect(searchRange(wholeSky, 960, 1_000, SNR_REF) / searchRange(wholeSky, 60, 1_000, SNR_REF)).toBeCloseTo(2, 10);
  expect(REFERENCE_RCS).toBeCloseTo(256, 6);
});

test('one receiver frame puts co-channel interference on the emitter bearing and a channel change removes it', () => {
  const emitter = at(2, 0, 20_000, { ...searching(), rcs: 0 });
  // Fixed draws exercise the real detector and strobe generator without a statistical sample.
  const frame = (channel: number) => stepRadar({ ...createRadar(0, REFERENCE_RADAR), on: true, channel },
    at(1, 0, 0), [emitter], emptyEnvironment(), 1, SCAN, () => 0.25);
  const sameChannel = frame(0);
  expect(sameChannel.length).toBeGreaterThan(0);
  expect(sameChannel.every(plot => plot.objectId === null)).toBe(true);
  for (const plot of sameChannel) expect(Math.abs(plot.bearing - Math.PI / 2)).toBeLessThan(REFERENCE_RADAR.beamWidth_deg * Math.PI / 180);
  expect(frame(1)).toEqual([]);
});

test('an unavailable search receiver produces neither echoes nor interference plots', () => {
  const radar = { ...createRadar(), on: true };
  const emitter = at(2, 0, 20_000, searching());
  const plots = stepRadar(radar, at(1, 0, 0), [emitter], emptyEnvironment(), 0, SCAN, () => 0.25);
  expect(plots).toEqual([]);
  expect(radar.sweep).toBeNull();
});

test('one receiver frame loses an echo behind a noise jammer and paints its strobe', () => {
  const target = at(2, 25_000, 0);
  const jammer = at(3, 40_000, 0, { rcs: 0, jammer: 1 });
  const frame = (jamming: boolean) => stepRadar({ ...createRadar(0, REFERENCE_RADAR), on: true },
    at(1, 0, 0), jamming ? [target, jammer] : [target], emptyEnvironment(), 1, SCAN, () => 0.25);
  expect(frame(false).some(plot => plot.objectId === target.id)).toBe(true);
  const jammed = frame(true);
  expect(jammed.some(plot => plot.objectId === target.id)).toBe(false);
  expect(jammed.some(plot => plot.objectId === null)).toBe(true);
  for (const plot of jammed) expect(Math.abs(plot.bearing)).toBeLessThan(REFERENCE_RADAR.beamWidth_deg * Math.PI / 180);
});

test('one receiver dwell resolves a DRFM reply at its false delay bearing and Doppler', () => {
  const target = at(2, 4_000, 0);
  const ghost = { key: 1_000_001, range_km: 1_000, bearing: 0.04, radial_kms: 0.5 };
  const dwell = (repeating: boolean) => stepRadar({ ...createRadar(0, REFERENCE_RADAR), on: true },
    at(1, 0, 0), [{ ...target, drfm: repeating ? [ghost] : null }], emptyEnvironment(), 1, SIM_DT, () => 0.25);
  expect(dwell(false).some(plot => plot.objectId === ghost.key)).toBe(false);
  const plots = dwell(true);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(true);
  const falseEcho = plots.find(plot => plot.objectId === ghost.key)!;
  expect(falseEcho).toBeDefined();
  // Box-Muller cos(2π·0.25) is zero: retain the production measurement path with zero measurement noise.
  expect(falseEcho.range).toBeCloseTo(5_000, 8);
  expect(falseEcho.bearing).toBeCloseTo(0.04, 10);
  expect(falseEcho.radial).toBeCloseTo(0.5, 10);
});

test('fire control in standby produces no plots; a held contact is the only source of plots with search off', () => {
  const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true };
  const own = at(1, 0, 0);
  const contacts = [at(2, 4000, 500), at(3, 3000, 0, { radar: { power: 1, channel: 0, ...illumination() } })];
  const environment = emptyEnvironment();
  const random = createRng(5);
  const observe = (lockKey: number | null) => {
    const plots = [];
    for (let k = 0; k < SCAN / SIM_DT; k++) plots.push(...stepRadar(radar, own, contacts, environment, 1, SIM_DT, random, lockKey));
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

test('the navigation MTI switch filters the search plot even when fire control measures the same contact on the same tick', () => {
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
    radar.lockPhase = lockInterval(radar);
    return stepRadar(radar, own, [target], environment, 1, SIM_DT, createRng(5), target.id)
      .filter(plot => plot.objectId === target.id);
  };
  expect(sample(true, false, false)).toHaveLength(1);
  expect(sample(true, false, true)).toHaveLength(0);
  const fcOnly = sample(false, true, false);
  expect(fcOnly).toHaveLength(1);
  expect(sample(false, true, true)).toEqual(fcOnly);
  const both = sample(true, true, false);
  expect(both).toHaveLength(2);
  expect(sample(true, true, true)).toEqual([both[1]]);
});

test('ESM hears out to its instrumented limit, not through our own plume, and plumes show on IR', () => {
  const limit = SENSOR_TUNING.esm.maxRange_km;
  expect(esmSnr(limit, (limit / SENSOR_TUNING.esm.rangeRef_km) ** 2)).toBeCloseTo(1, 12);
  expect(esmSnr(limit * 1.01, 1e6)).toBe(0);
  const emitter = at(2, 0, -50_000, searching());
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  expect(stepEsm(facingAway, [emitter], 1, createRng(1))).toHaveLength(1);
  expect(stepEsm({ ...facingAway, throttle: 1 }, [emitter], 1, createRng(1))).toHaveLength(0);
  const burning = at(3, 30_000, 0, { ir: 1 });
  const hits = Array.from({ length: 50 }, (_, i) => stepInfrared(facingAway, [burning], 1, createRng(i)).length);
  expect(hits.filter((n) => n > 0).length).toBeGreaterThan(45);
  expect(stepInfrared(facingAway, [at(4, 30_000, 0)], 1, createRng(2))).toHaveLength(0);
});

test('IR sees heat sources in one resolution cell as one spot, tagged with the brightest', () => {
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  // At 31,000 km, 0.1° apart: a burning escort and a cold hull beside it.
  const burning = at(5, 31_000, 0, { ir: 1 });
  const cold = at(6, 31_000, 31_000 * Math.tan(0.1 * Math.PI / 180), { ir: 1e-3 });
  for (let i = 0; i < 50; i++) {
    const plots = stepInfrared(facingAway, [cold, burning], 1, createRng(i));
    expect(plots.map((plot) => plot.objectId)).toEqual(plots.length ? [5] : []);
  }
  // Ten cells apart, the two are two spots.
  const apart = at(7, 31_000, 31_000 * Math.tan(10 * Math.PI / 180), { ir: 1 });
  const both = Array.from({ length: 50 }, (_, i) => stepInfrared(facingAway, [apart, burning], 1, createRng(i)).length);
  expect(Math.max(...both)).toBe(2);
});

test('an IR receiver stops a warm integration on shutdown and restarts from the current scene', () => {
  const own = at(1, 0, 0);
  const memory = createIrstMemory();
  const random = createRng(71);
  const bright = at(2, 1_000, 0, { ir: 1 });
  expect(stepInfrared(own, [bright], 1, random, memory)).toHaveLength(1);
  expect(stepInfrared(own, [bright], 0, random, memory)).toEqual([]);
  expect(memory.spots.size).toBe(0);
  const far = { ...bright, pos: { x: 1_000_000, y: 0 } };
  expect(stepInfrared(own, [far], 1, random, memory)).toEqual([]);
  const restored = stepInfrared(own, [bright], 1, random, memory);
  expect(restored).toHaveLength(1);
  expect(Number.isFinite(restored[0].bearing) && Number.isFinite(restored[0].err)).toBe(true);
});

test('coincident sources have no measurable passive line of sight', () => {
  const own = at(1, 0, 0);
  const source = at(2, 0, 0, { ...searching(), ir: 1 });
  expect(stepEsm(own, [source], 1, createRng(1))).toEqual([]);
  expect(stepEsm(own, [source], 0, createRng(1))).toEqual([]);
  expect(stepInfrared(own, [source], 1, createRng(1))).toEqual([]);
});

test('an active range measurement fuses into an existing ESM bearing contact without changing its number', () => {
  const own = at(1, 0, 0);
  // The corvette set as ESM hears it through its sidelobes: the strength the tracker expects of a
  // search radar at that range (§7.1), not the unit power of the ESM range tests.
  const target = at(2, 4_000, 0, searching(esmPowerOf(RADARS.mr25, false)));
  const tracker = createTracker();
  const random = createRng(7);
  for (let time = 0; time < 3; time++) updateTracker(tracker, [], stepEsm(own, [target], 1, random), time, own.pos);
  const number = tracker.tracks[0].number;
  expect(tracker.tracks[0].pos).toBeNull();
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, channel: 1 };
  const plots = stepRadar(radar, own, [target], emptyEnvironment(), 1, SIM_DT, random);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(true);
  updateTracker(tracker, plots, [], 3, own.pos);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].number).toBe(number);
  expect(tracker.tracks[0].pos).not.toBeNull();
  expect(tracker.tracks[0].sources).toEqual(expect.arrayContaining([eTrackSource.Esm, eTrackSource.Radar]));
});

test('each CHAFF kit releases one reflector and one flare; an empty dispenser releases nothing', () => {
  const { encounter, player, step, order } = duel();
  const kits = player.blueprint.ew.decoyKits;
  expect(shipView(player).ew.chaff).toBe(kits);
  for (let i = 0; i < kits + 1; i++) order({ kind: 'chaff' });
  step(SIM_DT);
  expect(shipView(player).ew.chaff).toBe(0);
  const objects = encounter.environment.objects;
  expect(objects.filter(object => object.kind === eObjectKind.Chaff)).toHaveLength(kits);
  expect(objects.filter(object => object.kind === eObjectKind.Flare)).toHaveLength(kits);
  expect(new Set(objects.map(object => object.id)).size).toBe(2 * kits);
  step(SIM_DT);
  expect(encounter.environment.objects).toHaveLength(2 * kits);
});

// Every bearing filter smooths a steady bearing below a third of one intercept's error.
test.each([[eBearingFilter.AlphaBetaGamma, () => 1 / 3], [eBearingFilter.Kalman, () => 1 / 3], [eBearingFilter.Imm, () => 1 / 3]])(
  'a bearing-only track turns smoothly: its bearing error shrinks with the smoothing time (%s)', (filter, ratio) => {
  const tuning = SENSOR_TUNING.tracker as { bearingFilter: eBearingFilter };
  const before = tuning.bearingFilter;
  tuning.bearingFilter = filter;
  onTestFinished(() => { tuning.bearingFilter = before; });
  const tracker = createTracker();
  const random = createRng(3);
  const emitter = at(2, 50_000, 0, searching());
  const own = at(1, 0, 0, { heading: 0 });
  const bearings: number[] = [];
  for (let k = 1; k <= 1200; k++) {
    updateTracker(tracker, [], stepEsm(own, [emitter], 1, random), k, own.pos);
    bearings.push(tracker.tracks[0].bearing);
  }
  const plotSigma = 2 * Math.PI / 180 / Math.sqrt(esmSnr(50_000, 1));
  const tail = bearings.slice(900);
  const rms = Math.sqrt(tail.reduce((sum, b) => sum + b * b, 0) / tail.length);
  expect(rms).toBeLessThan(plotSigma * ratio());
  const steps = tail.slice(1).map((b, i) => Math.abs(b - tail[i]));
  expect(Math.max(...steps)).toBeLessThan(plotSigma);
});

test('the same seed gives the same tracks', () => {
  const runs = [duel(), duel()];
  for (const run of runs) {
    run.order({ kind: 'radar', on: true });
    run.step(30);
  }
  expect(runs[0].player.sensors.tracker.tracks).toEqual(runs[1].player.sensors.tracker.tracks);
});

test.each([
  [eSide.Neutral, '#d8dadd'], [eSide.Red, '#ff766d'], [eSide.Blue, '#78b5ff'], [undefined, '#83a48b'],
] as const)('the %s contact uses one affiliation colour on both instruments while Vr keeps its sign', (side, color) => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null };
  for (const [radial, signed] of [[-0.75, '−0.75'], [0.75, '+0.75']] as const) {
    const track: TrackView = { number: 1, pos: { x: 10, y: 5 }, vel: { x: 0, y: 0 }, radial, sources: [eTrackSource.Radar],
      status: eTrackStatus.Confirmed, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0,
      uncertainty: 0, mature: false, iff: side ? { side, name: 'Relay Tender', fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS, pennant: 'F31' } : null };
    const observed = { ...view, tracks: [track] };
    const strokes: string[] = [];
    const ctx = { strokeStyle: '', save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, rect() {},
      arc() {}, closePath() {}, setLineDash() {}, fillText() {}, stroke() { strokes.push(this.strokeStyle); } };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, observed);
    expect(strokes).toEqual([color, color]);
    const [row] = contactRows(observed);
    expect(row.color).toBe(color);
    expect(row.cells[3]).toBe(signed);
  }
});

test('a LOCK searches our estimate of the target, not the target: outside that area nothing answers', () => {
  const own = at(1, 0, 0);
  const target = at(2, 4_000, 0);
  const environment = emptyEnvironment();
  const lockPlots = (aim: { pos: { x: number; y: number }; uncertainty: number }) => {
    const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true };
    const random = createRng(9);
    const plots = [];
    for (let k = 0; k < 120 / SIM_DT; k++) plots.push(...stepRadar(radar, own, [target], environment, 1, SIM_DT, random, target.id, aim));
    return plots.filter((plot) => plot.objectId === target.id).length;
  };
  // A good estimate: the dwell finds it. A wide one that still covers it: found, at a cost in SNR.
  expect(lockPlots({ pos: { x: 4_000, y: 30 }, uncertainty: 10 })).toBeGreaterThan(10);
  expect(lockPlots({ pos: { x: 4_000, y: 600 }, uncertainty: 500 })).toBeGreaterThan(10);
  // A virtual target that has drifted away from the real one: the beam looks at empty space.
  expect(lockPlots({ pos: { x: 4_000, y: 1_500 }, uncertainty: 100 })).toBe(0);
});

test('LOST contacts draw neither a bearing nor a selected-contact overlay', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 10, widthPx: 800, heightPx: 600, followOffset: null };
  const track: TrackView = {
    number: 1, pos: null, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Infrared],
    status: eTrackStatus.Lost, errAlong: 0, errCross: 0.01, bearing: 0, origin: { x: 0, y: 0 },
    age: 100, uncertainty: 0, mature: false, glow: 0.098,
  };
  let strokes = 0;
  const ctx: Partial<CanvasRenderingContext2D> = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() {}, setLineDash() {}, fillText() {}, stroke() { strokes++; },
    measureText() { throw new Error('A lost contact must not draw a label'); },
  };
  for (const pos of [null, { x: 100, y: 0 }]) {
    drawTracks(ctx as CanvasRenderingContext2D, camera, { ...view, tracks: [{ ...track, pos }] });
    drawTracks(ctx as CanvasRenderingContext2D, camera, { ...view, tracks: [{ ...track, pos }] }, { kind: 'track', number: 1 });
  }
  expect(strokes).toBe(0);
});

test('a bearing takes the colour of the sensor that gives it, never an affiliation, RWR or task colour', () => {
  expect(bearingColor({ sources: [eTrackSource.Infrared] }, eRelation.Hostile)).toBe(SOURCE_COLORS.I);
  expect(bearingColor({ sources: [eTrackSource.Infrared, eTrackSource.Esm] }, eRelation.Hostile)).toBe(SOURCE_COLORS.E);
  expect(bearingColor({ sources: [eTrackSource.Radar, eTrackSource.Infrared] }, eRelation.Hostile)).toBe(SOURCE_COLORS.I);
  // Radar and passive radar draw no line of their own: the affiliation colour stands in.
  expect(bearingColor({ sources: [eTrackSource.Radar] }, eRelation.Hostile)).toBe(CONTACT_COLORS.hostile);
  const taken = new Set<string>([...Object.values(CONTACT_COLORS), ...Object.values(RWR_COLORS), MISSION_COLOR]);
  for (const colour of Object.values(SOURCE_COLORS)) expect(taken.has(colour)).toBe(false);
  expect(new Set(Object.values(SOURCE_COLORS)).size).toBe(2);
});

test('track numbers stay short: a new contact takes the smallest free number, never one a round in flight follows', () => {
  const tracker = createTracker();
  const plot = (objectId: number) => ({ kind: eRangeSensor.Radar as const, objectId, pos: { x: 100 * objectId, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
    range: 100 * objectId, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02 });
  updateTracker(tracker, [plot(1), plot(2), plot(3)], [], 0, { x: 0, y: 0 });
  expect(tracker.tracks.map((t) => t.number)).toEqual([1, 2, 3]);
  // Track 2 is gone: the next contact takes its number.
  tracker.tracks = tracker.tracks.filter((t) => t.number !== 2);
  updateTracker(tracker, [plot(4)], [], 1, { x: 0, y: 0 });
  expect(tracker.tracks.find((t) => t.key === 4)?.number).toBe(2);
  // A number our torpedo still follows is skipped.
  tracker.tracks = tracker.tracks.filter((t) => t.number !== 1);
  tracker.reserved = new Set([1]);
  updateTracker(tracker, [plot(5)], [], 2, { x: 0, y: 0 });
  expect(tracker.tracks.find((t) => t.key === 5)?.number).toBe(4);
});

test('a contact recovered before its old LOST entry expires keeps its new number and receives subsequent plots', () => {
  const tracker = createTracker();
  const origin = { x: 0, y: 0 };
  const plot: RadarPlot = {
    kind: eRangeSensor.Radar, objectId: 7, pos: { x: 4_000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
    range: 4_000, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
  };
  // A steady echo long enough for TRK: only a tracked contact is remembered after its echo goes.
  const lostAt = SENSOR_TUNING.tracker.lost_s + 221;
  for (let time = 0; time <= 220; time += 10) updateTracker(tracker, [plot], [], time, origin);
  updateTracker(tracker, [], [], lostAt, origin);
  updateTracker(tracker, [plot], [], lostAt + 1, origin);
  expect(tracker.tracks.map(({ number, status }) => [number, status])).toEqual([[1, 'lost'], [2, 'tentative']]);

  const expiredAt = lostAt + SENSOR_TUNING.tracker.lostShown_s + 1;
  for (const time of [expiredAt - 120, expiredAt - 60, expiredAt]) updateTracker(tracker, [plot], [], time, origin);
  // Another echo elsewhere, outside the track's gates, starts a track of its own.
  updateTracker(tracker, [{ ...plot, objectId: 8, pos: { x: 0, y: 4_000 }, bearing: Math.PI / 2 }], [], expiredAt + 1, origin);
  expect(tracker.tracks.map(({ key, number, status }) => [key, number, status])).toEqual([[7, 2, 'confirmed'], [8, 1, 'tentative']]);
});
