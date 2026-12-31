import { direction } from '../fixtures/guidance';
import { expect, test, vi } from 'vitest';
import { createDefaultFlight } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { trackRelation } from '../../src/sim/ship/registry';
import { Torpedo } from '../../src/sim/weapons/torpedo/Torpedo';
import { RoundReadout } from '../../src/sim/weapons/reports/RoundReadout';
import type { RoundState } from '../../src/sim/weapons/torpedo/RoundState';
import { emitterOnBearing, pickContact, salvoOrder, selectedRadarTrack, visibleSelection, weaponControls } from '../../src/game/contactSelection';
import { ContactRows } from '../../src/ui/models/ContactRows';
import { eBridgeStation } from '../../src/ui/enums';
import { drawTracks } from '../../src/render/tracks';
import { navContactDetails } from '../../src/ui/navContactCard';
import { wpnContactDetails } from '../../src/ui/wpnContactCard';
import { eTubeSize, eShipType, eShipTypeCode, eSide } from '../../src/sim/ship/enums';
import { eEmitterKind, eStandardIdentity, eFireControlMode, eTrackMode, eTrackStatus, eTrackSource } from '../../src/sim/sensors/enums';
import { eFixSource, eGuidanceMode, eGuidanceState, eLaunchReason, eRoundFormat, eThrustPhase } from '../../src/sim/weapons/enums';

function munition(id: number, ownerId: number, launchNumber: number): RoundState {
  return {
    format: eRoundFormat.Split, id, ownerId, launchNumber, pos: { x: 100, y: 50 }, vel: { x: 2, y: 0 },
    trackNumber: 99, launched: 30, launchVelocity: { x: 0, y: 0 }, deltaVLeft: 7, homing: 77, seekerOn: true, type: 'dual', size: eTubeSize.Standard, mode: eGuidanceMode.Active, closest: null, burning: false,
    aim: direction(Math.atan2(30, 100), 30),
  };
}

function commandRound(): RoundState {
  return { ...munition(7, 1, 2), type: 'cmd', homing: null, seekerOn: false,
    aim: { pos: { x: 200, y: 80 }, vel: { x: 0, y: 0 }, time: 30 } };
}

function readTelemetry(ship: ReturnType<typeof createSpaceShip>, round: RoundState) {
  ship.PublishTelemetry([RoundReadout.Capture(Torpedo.Restore(round))]);
  return shipView(ship, null, 42);
}

function ownView(round = munition(7, 1, 2)) {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  return readTelemetry(ship, round);
}

test('datalink reports a stable own launch number and flight age, without disclosing an enemy or a hidden target', () => {
  const { torpedoes } = ownView();
  expect(torpedoes).toHaveLength(1);
  expect(torpedoes[0]).toMatchObject({ launchNumber: 2, flightTime: 12, targetTrack: 99, trackAvailable: false });
  expect(torpedoes[0]).not.toHaveProperty('id');
  expect(torpedoes[0]).not.toHaveProperty('homing');
  expect(torpedoes[0]).not.toHaveProperty('trackKey');
});

const track: TrackView = {
  number: 2, status: eTrackStatus.Confirmed, pos: { x: 400, y: 50 }, vel: { x: 0, y: 0 }, radial: 0,
  sources: [eTrackSource.Radar], errAlong: 1, errCross: 1, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 1, mature: true,
};
const sensor = { kind: 'track', number: 2 } as const;
const own = { kind: 'ownTorpedo', number: 2 } as const;

test.each([
  [7, false, 'COAST 7.00 KM/S'],
  [3.42, true, 'TURN 3.42 KM/S'],
  [0.003, false, 'COAST <0.01 KM/S'],
  [0, true, 'DRY 0.00 KM/S'],
] as const)('own Δv of %f is distinct from receiver state and visible without changing the selection', (deltaVLeft, burning, label) =>
{
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const round = munition(7, 1, 2);
  Object.assign(round, { type: 'arm', mode: eGuidanceMode.Infrared, homing: null, deltaVLeft, burning });
  const view = readTelemetry(ship, round);
  expect(view.torpedoes[0]).toMatchObject({ deltaVLeft, burning });
  for (const station of ['navigation', 'weapon'] as const)
  {
    const fields = (station === 'navigation' ? navContactDetails : wpnContactDetails)(view, own)!.fields;
    expect(fields.length).toBeLessThanOrEqual(station === 'navigation' ? 11 : 15);
    expect(fields.find(f => f.label === 'ΔV')?.value).toBe(label);
    expect(fields.find(f => f.label === 'PHASE')?.value).toBe(station === 'navigation' ? 'INIT SEARCH PPN' : 'INIT PPN');
    if (station === 'weapon') expect(fields.find(f => f.label === 'HEAD')?.value).toBe('SEARCH');
    expect(ContactRows.Read(view, station === 'navigation' ? eBridgeStation.Navigation : eBridgeStation.Weapon).find(row => row.selection.kind === 'ownTorpedo')?.identification).toContain(label);
  }
});

test('NAV shows the track, identity, bearing and measured range while WEAPON keeps five readings for the same contacts', () => {
  const view = ownView();
  const ranged = { ...track, pos: { x: view.own.pos.x + 100, y: view.own.pos.y } };
  const ray = { ...track, number: 7, status: eTrackStatus.Tentative as const, pos: null, bearing: Math.PI / 2, sources: [eTrackSource.Esm] as const };
  const rawEcho = { ...ranged, number: 8, status: eTrackStatus.Tentative as const };
  const observed = { ...view, tracks: [ranged, ray, rawEcho] };
  const nav = ContactRows.Read(observed, eBridgeStation.Navigation);
  const weapon = ContactRows.Read(observed);
  expect(nav.map(row => row.selection)).toEqual([own, sensor, { kind: 'track', number: 7 }]);
  expect(nav.map(row => row.selection)).toEqual(weapon.map(row => row.selection));
  expect(nav.map(row => row.cells)).toEqual([
    ['W02', 'OWN', expect.stringMatching(/^\d{3}°$/), expect.stringMatching(/^\d[\d,]*$/)], ['T02 ', '—', '090°', '100'], ['T07?', '—', '000°', '—'],
  ]);
  expect(weapon.every(row => row.cells.length === 5)).toBe(true);
  // A placeholder zero without precision is unknown. A measured zero remains a real reading.
  expect(weapon[2].cells).toEqual(['T07?', '000°', '—', '—', '—']);
  const exact = ContactRows.Read({ ...view, tracks: [ranged, { ...ray, radialSigma: 0 }, rawEcho] });
  expect(exact[2].cells).toEqual(['T07?', '000°', '—', '0.00', '—']);
});

test('the display distinguishes a neutral reply, a remembered pennant and an unidentified contact', () => {
  const civilian = { name: 'Relay Tender', shipType: eShipType.Corvette, prefix: eShipTypeCode.FS, pennant: 'F31', side: eSide.Neutral } as const;
  expect(trackRelation(eSide.Blue, { iff: civilian })).toBe(eStandardIdentity.Neutral);
  expect(trackRelation(eSide.Blue, { iff: null, lastIff: civilian })).toBe(eStandardIdentity.Neutral);
  expect(trackRelation(eSide.Blue, { iff: null })).toBe(eStandardIdentity.Unknown);
});

test('both kinds of contact can share a number, and an expired own contact clears without selecting its namesake', () => {
  const view = { ...ownView(), tracks: [track] };
  expect(pickContact(view, { x: 110, y: 50 }, 14)).toEqual(own);
  expect(pickContact(view, { x: 400, y: 55 }, 14)).toEqual(sensor);
  expect(pickContact(view, { x: 140, y: 50 }, 14)).toBeNull();
  expect(visibleSelection({ ...view, torpedoes: [] }, own)).toBeNull();
  expect(visibleSelection(view, sensor)).toEqual(sensor);
});

test('selecting own telemetry or clearing the selection releases radar follow', () => {
  const view = { ...ownView(), tracks: [track], lock: 2 };
  view.radar.fireControlOn = true;
  expect(selectedRadarTrack(view, own)).toBeNull();
  expect(selectedRadarTrack(view, null)).toBeNull();
  expect(weaponControls(view, own).fireReason).toBe('Own torpedo');
});

test('a bearing can be inspected along its centre line without acquiring a range', () => {
  const east = { ...track, number: 20, pos: null, bearing: 0, errCross: 0.01 };
  const north = { ...track, number: 21, pos: null, bearing: Math.PI / 2, errCross: 0.01, status: eTrackStatus.Tentative as const };
  const view = { ...ownView(), torpedoes: [], tracks: [east, north] };
  for (const [point, number] of [[{ x: 900, y: 3 }, 20], [{ x: -2, y: 450 }, 21]] as const) {
    const selected = pickContact(view, point, 14);
    expect(selected).toEqual({ kind: 'track', number });
    expect(visibleSelection(view, selected)).toEqual(selected);
    expect(weaponControls(view, selected)).toMatchObject({ fireReason: expect.stringMatching(/^No range/), salvoAllowed: false });
    expect(selectedRadarTrack({ ...view, radar: { ...view.radar, fireControlOn: true } }, selected)).toBeNull();
  }
  for (const point of [{ x: 0, y: 0 }, { x: 8, y: 1 }, { x: -100, y: 1 }, { x: 450, y: 70 }]) {
    expect(pickContact(view, point, 14)).toBeNull();
  }
  const withSymbol = { ...view, tracks: [east, { ...track, number: 3, pos: { x: 900, y: 7 } }] };
  expect(pickContact(withSymbol, { x: 900, y: 1 }, 14)).toEqual({ kind: 'track', number: 3 });
});

test('echo and vector switches control their own paint while the contact symbol stays visible', () => {
  const view = { ...ownView(), torpedoes: [], plots: [{ pos: { x: 20, y: 20 }, age: 3 }],
    tracks: [{ ...track, pos: { x: 150, y: 50 }, vel: { x: 1, y: 0 }, velocitySigma: 0.01 }] };
  const cam = { center: { x: 0, y: 0 }, widthPx: 400, heightPx: 200, kmPerPx: 10, followOffset: null };
  const ctx = { save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, stroke() {},
    createRadialGradient() { return { addColorStop() {} }; }, translate() {},
    fillRect: vi.fn(), rect: vi.fn(), lineTo: vi.fn(), fillText: vi.fn() };
  for (const layers of [undefined, { echoes: false, vectors: true }, { echoes: true, vectors: false }]) {
    vi.clearAllMocks();
    drawTracks(ctx as unknown as CanvasRenderingContext2D, cam, view, null, layers);
    expect(ctx.fillRect).toHaveBeenCalledTimes(layers?.echoes === false ? 0 : 2);
    if (layers?.vectors === false) expect(ctx.lineTo).not.toHaveBeenCalled();
    else expect(ctx.lineTo).toHaveBeenCalledWith(275, 95);
    expect(ctx.rect).toHaveBeenCalledOnce();
    // A short label: the number (and identity) only; the sources are on the contact card.
    expect(ctx.fillText).toHaveBeenCalledWith('T02', 227, 84);
  }
});

test('zoom spreads and softens only the echo halo, clamped outside two zoom steps', () => {
  const view = { ...ownView(), tracks: [], torpedoes: [], plots: [{ pos: { x: 20, y: 20 }, age: 3 }] };
  const cam = { center: { x: 0, y: 0 }, widthPx: 400, heightPx: 200, followOffset: null };
  const paints: { width: number; alpha: number }[] = [];
  const ctx = { globalAlpha: 1, save() {}, restore() {}, translate() {},
    createRadialGradient() { return { addColorStop() {} }; },
    fillRect(_x: number, _y: number, width: number) {
    paints.push({ width, alpha: this.globalAlpha });
  } };
  function echoAt(kmPerPx: number) {
    paints.length = 0;
    drawTracks(ctx as unknown as CanvasRenderingContext2D, { ...cam, kmPerPx }, view);
    const [halo, core] = paints;
    return { halo, core };
  }
  const far = echoAt(8), middle = echoAt(4), near = echoAt(2);
  expect(echoAt(16)).toEqual(far);
  expect(echoAt(1)).toEqual(near);
  expect([far, middle, near].map(({ halo }) => halo.width)).toEqual([18, 21, 24]);
  expect(far.halo.alpha).toBeGreaterThan(middle.halo.alpha);
  expect(middle.halo.alpha).toBeGreaterThan(near.halo.alpha);
  expect(near.core).toEqual(far.core);
});

test('only the selected ranged contact displays its uncertainty ellipse', () => {
  const view = { ...ownView(), torpedoes: [], tracks: [
    { ...track, mode: eTrackMode.Acquiring, errAlong: 100, errCross: 50, pos: { x: 150, y: 50 } },
    { ...track, number: 3, errAlong: 80, errCross: 70, pos: { x: -150, y: -50 } },
  ] };
  const cam = { center: { x: 0, y: 0 }, widthPx: 400, heightPx: 200, kmPerPx: 10, followOffset: null };
  const ctx = { save() {}, restore() {}, beginPath() {}, stroke() {}, moveTo() {}, rect() {},
    lineTo() {}, fillText() {}, ellipse: vi.fn() };
  const canvas = ctx as unknown as CanvasRenderingContext2D;
  drawTracks(canvas, cam, view);
  expect(ctx.ellipse).not.toHaveBeenCalled();
  drawTracks(canvas, cam, view, sensor);
  expect(ctx.ellipse).toHaveBeenCalledOnce();
  expect(ctx.ellipse.mock.calls[0].slice(0, 4)).toEqual([215, 95, 20, 10]);
});

test('selected bearing stays a labelled line across a panned view, with no point symbol or offscreen label', () => {
  const ray = { ...track, pos: null, origin: { x: 0, y: 0 }, bearing: 0, errCross: 0.005 };
  const view = { ...ownView(), torpedoes: [], tracks: [ray] };
  const cam = { center: { x: 1e5, y: 0 }, widthPx: 400, heightPx: 200, kmPerPx: 1, followOffset: null };
  const ctx = { save() {}, restore() {}, setLineDash() {}, beginPath() {}, closePath() {}, fill() {}, stroke() {},
    arc: vi.fn(), measureText: () => ({ width: 100 }), moveTo: vi.fn(), lineTo: vi.fn(), rect: vi.fn(), fillText: vi.fn() };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, cam, view, sensor);
  expect(ctx.moveTo).toHaveBeenCalledWith(0, 100);
  expect(ctx.lineTo).toHaveBeenCalledWith(400, 100);
  expect(ctx.fillText).toHaveBeenCalledWith('T02 BEARING ONLY', 206, 94);
  expect(ctx.rect).not.toHaveBeenCalled();
  ctx.fillText.mockClear();
  const neighbour = { ...track, number: 3, pos: { x: cam.center.x + 42, y: 6 } };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, cam, { ...view, tracks: [ray, neighbour] }, sensor);
  expect(ctx.fillText).toHaveBeenCalledWith('T02 BEARING ONLY', 94, 94);
  ctx.fillText.mockClear();
  drawTracks(ctx as unknown as CanvasRenderingContext2D, { ...cam, center: { x: 0, y: 1e5 } }, view, sensor);
  expect(ctx.fillText).not.toHaveBeenCalled();
});

test('actions reflect current track quality, radar and weapon readiness', () => {
  const view = { ...ownView(), tracks: [track] };
  expect(weaponControls(view, sensor)).toMatchObject({ state: 'TARGET READY', tubeFires: [false, true] });
  expect(selectedRadarTrack(view, sensor)).toBeNull();
  view.radar.on = true;
  expect(selectedRadarTrack(view, sensor)).toBeNull();
  view.radar.on = false;
  view.radar.fireControlOn = true;
  expect(selectedRadarTrack(view, sensor)).toBe(track.number);
  expect(selectedRadarTrack({ ...view, tracks: [{ ...track, status: eTrackStatus.Coasting }] }, sensor)).toBe(track.number);
  expect(selectedRadarTrack({ ...view, tracks: [{ ...track, status: eTrackStatus.Lost }] }, sensor)).toBeNull();
  expect(selectedRadarTrack({ ...view, radar: { ...view.radar, fireControlAvailable: false } }, sensor)).toBeNull();
  // The fire-control radar locks nothing beyond its own range.
  expect(selectedRadarTrack({ ...view, radar: { ...view.radar, fireControlRange_km: 10 } }, sensor)).toBeNull();
  expect(weaponControls({ ...view, weapons: { ...view.weapons, bayEffectiveness: 0 } }, sensor).fireReason).toBe('Weapon bay offline');
  expect(weaponControls({ ...view, tracks: [{ ...track, pos: null }] }, sensor).fireReason).toMatch(/^No range/);
  expect(weaponControls({ ...view, tracks: [{ ...track, status: eTrackStatus.Lost }] }, sensor).tubeFires).toEqual([false, true]);
  view.lock = track.number;
  view.radar.fireControlMode = eFireControlMode.Track;
  expect(weaponControls(view, sensor).tubeNoChannel[0]).toBe(true);
  view.radar.fireControlReady = true;
  expect(weaponControls(view, sensor)).toMatchObject({ state: 'TARGET READY', fireReason: '', salvoAllowed: true });
  view.weapons.tubesReady = 0;
  view.weapons.tubeReadyIn = view.weapons.tubeReadyIn.map(() => 100);
  expect(weaponControls(view, sensor)).toMatchObject({ fireReason: 'Tubes reloading', salvoAllowed: false, state: 'LOADING' });
  view.weapons.magazine = 0;
  expect(weaponControls(view, sensor)).toMatchObject({ fireReason: 'Magazine empty', salvoAllowed: false });
  const lost = { ...view, shipStatus: { ...view.shipStatus, destroyed: true } };
  expect(weaponControls(lost, sensor).fireReason).toBe('Ship offline');
});

test('a loaded tube reports an unavailable channel on an unusable selection, not on an empty bridge', () => {
  const view = ownView();
  const weapons = { ...view.weapons, tubeLoads: ['sarh', 'arm'] as const, tubeReadyIn: [0, 0] };
  for (const status of [eTrackStatus.Coasting, eTrackStatus.Lost, eTrackStatus.Confirmed]) {
    const model = { ...view, weapons, tracks: [{ ...track, status, sources: [], pos: null }] };
    expect(weaponControls(model, sensor)).toMatchObject({ tubeNoChannel: [true, true], tubeFires: [false, false] });
    expect(weaponControls(model, null).tubeNoChannel).toEqual([false, false]);
  }
});

test('a PSV point cannot light either SARH key from position, selection or another row alone', () => {
  const view = ownView();
  const contact = { ...track, mode: eTrackMode.Passive, reference: 41, sinceRange: 5930,
    sources: [eTrackSource.Esm, eTrackSource.Infrared], pos: { x: 40000, y: 0 } };
  const weapons = { ...view.weapons, tubeLoads: ['sarh', 'sarh'] as const, tubeReadyIn: [0, 0] };
  const radar = { ...view.radar, on: true, fireControlOn: true, fireControlMode: eFireControlMode.Track };
  const model = { ...view, weapons, radar, tracks: [contact], lock: track.number };
  const unavailable = { state: 'NO LCK', salvoAllowed: false, tubeFires: [false, false], readyForTarget: 0 };
  expect(weaponControls({ ...model, lock: null }, sensor)).toMatchObject(unavailable);
  expect(weaponControls({ ...model, lock: 3 }, sensor)).toMatchObject(unavailable);
  expect(weaponControls({ ...model, tracks: [{ ...contact, fireControlEligible: false }] }, sensor)).toMatchObject(unavailable);
  expect(weaponControls({ ...model, radar: { ...radar, fireControlMode: eFireControlMode.Standby } }, sensor)).toMatchObject(unavailable);
  expect(weaponControls(model, { ...sensor, reference: 42 })).toMatchObject({ salvoAllowed: false, state: 'NO TARGET' });
});

test('the ARM key stays ready through RF and IR gaps while SARH follows the lock', () => {
  const view = ownView();
  const radar = { ...view.radar, fireControlOn: true, fireControlMode: eFireControlMode.Illuminate, fireControlReady: true };
  const weapons = { ...view.weapons, tubeLoads: ['sarh', 'arm'] as const, tubeReadyIn: [0, 0] };
  const model = { ...view, weapons, radar, tracks: [track], lock: track.number };
  expect(weaponControls(model, sensor)).toMatchObject({ tubeFires: [true, true], readyForTarget: 2 });
  for (const source of [eTrackSource.Esm, eTrackSource.Infrared]) {
    const tracks = [{ ...track, sources: [source], activeInfrared: source === eTrackSource.Infrared,
      activeEmitters: source === eTrackSource.Esm ? [eEmitterKind.FireControl] : [] }];
    expect(weaponControls({ ...model, tracks }, sensor)).toMatchObject({ tubeFires: [true, true], readyForTarget: 2 });
    expect(weaponControls({ ...model, tracks, lock: null }, sensor)).toMatchObject({ tubeFires: [false, true], readyForTarget: 1 });
  }
  expect(weaponControls({ ...model, weapons: { ...weapons, salvo: true } }, sensor))
    .toMatchObject({ state: 'SALVO ACTIVE', tubeFires: [false, false], salvoAllowed: false });
  const empty = { ...weapons, tubeLoads: [null, 'arm'] as const, tubeLoaders: ['sarh', 'arm'] as const,
    stores: { ...weapons.stores, sarh: 0 } };
  expect(weaponControls({ ...model, weapons: empty }, sensor))
    .toMatchObject({ state: 'TARGET READY', tubeNoChannel: [false, false], loading: false, salvoAllowed: true });
  expect(weaponControls({ ...model, weapons: { ...empty, stores: { ...empty.stores, sarh: 1 } } }, sensor))
    .toMatchObject({ state: 'TARGET READY', tubeNoChannel: [false, false], loading: true, salvoAllowed: true });
});

test('CMD with LP needs a point while ARM can search along a retained bearing', () => {
  const view = ownView();
  const weapons = { ...view.weapons, tubeLoads: ['cmd', 'arm'] as const, tubeReadyIn: [0, 0] };
  const model = { ...view, weapons, tracks: [track], lock: null };
  expect(weaponControls(model, sensor).tubeFires).toEqual([true, true]);
  expect(weaponControls({ ...model, cmsAvailable: false }, sensor))
    .toMatchObject({ tubeFires: [false, false], state: 'NO CMS' });
  const heard = { ...track, mode: eTrackMode.Bearing, pos: null, activeEmitters: [eEmitterKind.Radar], sources: [eTrackSource.Esm] };
  const mixed = { ...model, tracks: [heard] };
  expect(weaponControls(mixed, sensor)).toMatchObject({
    state: 'TARGET READY', tubeFires: [false, true], readyForTarget: 1,
    channelReasons: [eLaunchReason.NoRange, eLaunchReason.Ready],
  });
  expect(salvoOrder(mixed, sensor)?.ready).toEqual([false, true]);
  const dark = { ...heard, activeEmitters: [] };
  const remembered = { ...dark, status: eTrackStatus.Coasting, sources: [] };
  for (const row of [dark, remembered, { ...dark, status: eTrackStatus.Tentative }]) {
    expect(weaponControls({ ...model, tracks: [row] }, sensor)).toMatchObject({
      state: 'TARGET READY', tubeFires: [false, true], channelReasons: [eLaunchReason.NoRange, eLaunchReason.Ready],
    });
  }
  const blocked = { ...weapons, tubeLoads: ['cmd', 'sarh'] as const };
  expect(weaponControls({ ...model, weapons: blocked, tracks: [remembered] }, sensor))
    .toMatchObject({ state: 'NO CHANNEL', channelReasons: [eLaunchReason.NoRange, eLaunchReason.NoContact] });
  for (const invalid of [{ ...remembered, bearing: NaN }, { ...remembered, bearingAvailable: false },
    { ...remembered, status: eTrackStatus.Lost }, { ...remembered, mode: eTrackMode.Lost }]) {
    expect(weaponControls({ ...model, tracks: [invalid] }, sensor).salvoAllowed).toBe(false);
  }
});

test('a bearing takes only the rounds that can home along it: ARM, never SARH', () => {
  const view = ownView();
  const heard = { ...track, pos: null, activeEmitters: [eEmitterKind.Radar], sources: [eTrackSource.Esm] as TrackView['sources'] };
  const weapons = { ...view.weapons, tubeLoads: ['sarh', 'sarh', 'arm', 'arm'] as const, tubeReadyIn: [0, 0, 0, 0], tubesReady: 4 };
  // A transmitter heard by ESM: only the anti-radiation rounds can home on it.
  const controls = weaponControls({ ...view, tracks: [heard], weapons }, sensor);
  expect(controls).toMatchObject({ fireReason: '', salvoAllowed: true, readyForTarget: 2 });
  expect(controls.tubeFires).toEqual([false, false, true, true]);
  // The SARH tubes have no channel to it: lit yellow, they do not fire.
  expect(controls.tubeNoChannel).toEqual([true, true, false, false]);
  const sarhOnly = { ...weapons, tubeLoads: ['sarh', 'sarh', 'sarh', 'sarh'] as const };
  expect(weaponControls({ ...view, tracks: [heard], weapons: sarhOnly }, sensor)).toMatchObject({
    state: 'NO RNG', fireReason: expect.stringMatching(/position/), salvoAllowed: false,
  });
  // ARM can home on the plume using infrared. SARH has no infrared mode.
  const plume = { ...heard, activeEmitters: [], activeInfrared: true, sources: [eTrackSource.Infrared] as TrackView['sources'] };
  expect(weaponControls({ ...view, tracks: [plume], weapons: sarhOnly }, sensor)).toMatchObject({ state: 'NO RNG', salvoAllowed: false });
  const mixed = weaponControls({ ...view, tracks: [plume], weapons }, sensor);
  expect(mixed.tubeFires).toEqual([false, false, true, true]);
  expect(mixed.tubeNoChannel).toEqual([true, true, false, false]);
});

test('a click on a radar warning bearing selects the emitter we hold on that bearing', () => {
  const view = ownView();
  const bearing = Math.PI / 4;
  const own = view.own.pos;
  const along = (km: number, turn = 0) => ({ x: own.x + km * Math.cos(bearing + turn), y: own.y + km * Math.sin(bearing + turn) });
  // A ranged contact we also hear (E), far out on the warning bearing, and an infrared bearing near it.
  const locker = { ...track, number: 30, pos: along(6_000, 0.01), sources: [eTrackSource.Esm, eTrackSource.Radar] as TrackView['sources'] };
  const plume = { ...track, number: 31, pos: null, bearing: bearing - 0.04, sources: [eTrackSource.Infrared] as TrackView['sources'] };
  const point = along(3_000);
  const warned = { ...view, torpedoes: [], tracks: [plume, locker], rwr: { ...view.rwr, lock: true, lockBearings: [bearing] } };
  // Without the warning the click finds nothing: the contact's symbol is 3,000 km away.
  expect(pickContact({ ...warned, rwr: { ...warned.rwr, lockBearings: [] } }, point, 60)).toBeNull();
  // On the warning line it selects the transmitter on that bearing.
  expect(pickContact(warned, point, 60)).toEqual({ kind: 'track', number: 30 });
  // A torpedo seeker's warning line (red) selects the contact on its bearing the same way.
  expect(pickContact({ ...warned, rwr: { ...warned.rwr, lockBearings: [], seekerBearings: [bearing] } }, point, 60))
    .toEqual({ kind: 'track', number: 30 });
  expect(emitterOnBearing(warned, bearing + 0.5)).toBeNull();
});

test('a dead-reckoned contact gives the radar tubes no launch channel', () => {
  const view = ownView();
  const weapons = { ...view.weapons, tubeLoads: ['sarh', 'sarh'] as const };
  const remembered = { ...track, status: eTrackStatus.Coasting as const, mode: eTrackMode.DeadReckoning };
  expect(weaponControls({ ...view, weapons, tracks: [remembered] }, sensor)).toMatchObject({
    fireReason: expect.stringMatching(/^Dead reckoning/), salvoAllowed: false,
  });
});

test.each([eTrackMode.DeadReckoning, eTrackMode.Datum])('CMD and ARM can fire at a coasting %s point, only ARM after loss', mode =>
{
    const view = ownView();
    const weapons = { ...view.weapons, tubeLoads: ['cmd', 'arm', 'sarh'] as const, tubeReadyIn: [0, 0, 0] };
    const stale = { ...track, status: eTrackStatus.Coasting, mode, sources: [eTrackSource.Esm] };
    const model = { ...view, weapons, tracks: [stale], lock: track.number, radar: { ...view.radar, fireControlReady: true } };
    expect(weaponControls(model, sensor)).toMatchObject({
        state: 'TARGET READY', fireReason: '', tubeFires: [true, true, false], readyForTarget: 2,
    });
    expect(weaponControls({ ...model, cmsAvailable: false }, sensor).salvoAllowed).toBe(false);
    const lost = { ...model, tracks: [{ ...stale, status: eTrackStatus.Lost, mode: eTrackMode.Lost }] };
    expect(salvoOrder(lost, sensor)?.ready).toEqual([false, true, false]);
    expect(weaponControls({ ...lost, weapons: { ...weapons, tubeLoads: ['cmd', 'sarh'] as const } }, sensor))
        .toMatchObject({ state: 'TRACK UNAVAILABLE', fireReason: 'Track lost', salvoAllowed: false });
});

test('an own torpedo card shows its steering law and fuse state; another ship\'s rounds have no card', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const ours = munition(7, 1, 2);
  const enemy = RoundReadout.Capture(Torpedo.Restore(munition(8, 2, 1)));
  expect(() => ship.PublishTelemetry([RoundReadout.Capture(Torpedo.Restore(ours)), enemy])).toThrow(/Foreign telemetry/);
  const view = (armed: boolean) => readTelemetry(ship, { ...ours, armed });
  const safe = view(false);
  expect(safe.torpedoes).toHaveLength(1);
  expect(safe.torpedoes[0]).toMatchObject({ launchNumber: 2, law: 'trueProportional', armed: false });
  const field = (v: ReturnType<typeof view>, label: string) =>
    navContactDetails(v, { kind: 'ownTorpedo', number: 2 })?.fields.find((f) => f.label === label)?.value;
  expect(field(safe, 'FUSE')).toBe('SAFE');
  expect(field(safe, 'PHASE')).toBe('INIT ARH TPN');
  expect(wpnContactDetails(safe, own)!.fields.find(f => f.label === 'PHASE')?.value).toContain('TPN');
  const arm = readTelemetry(ship, { ...ours, type: 'arm', mode: eGuidanceMode.Infrared });
  expect(field(arm, 'PHASE')).toBe('INIT IR PPN');
  expect(wpnContactDetails(arm, own)!.fields.find(f => f.label === 'PHASE')?.value).toBe('INIT PPN');
  expect(field(view(true), 'FUSE')).toBe('ARMED');
  // The enemy round (owner 2, launch 1) is not ours: no card for it.
  expect(navContactDetails(view(true), { kind: 'ownTorpedo', number: 1 })).toBeFalsy();
});

test.each([
    ['sarh', eGuidanceMode.SemiActive, 'SARH', 'SARH'],
    ['dual', eGuidanceMode.SemiActive, 'DUAL', 'SARH'],
    ['dual', eGuidanceMode.Active, 'DUAL', 'ARH'],
] as const)('the %s family is distinct from the %s receiver on both cards', (type, mode, family, channel) =>
{
    const round = { ...munition(7, 1, 2), type, mode };
    for (const homing of [null, 88])
    {
        const model = ownView({ ...round, homing });
        const nav = navContactDetails(model, own)!.fields;
        const wpn = wpnContactDetails(model, own)!.fields;
        for (const fields of [nav, wpn]) expect(fields.find(f => f.label === 'CLS')?.value).toContain(family);
        const head = homing === null ? channel + ' SEARCH' : channel;
        expect(wpn.find(f => f.label === 'HEAD')?.value).toBe(head);
        expect(nav.find(f => f.label === 'PHASE')?.value).toContain(head);
    }
});

test('the radar head and computer remember a lost echo without a command receiver', () =>
{
    const round = { ...munition(7, 1, 2), armed: true, mode: eGuidanceMode.SemiActive, seekerAcquired: true, homing: null,
        aim: direction(0, 30), burning: true,
        thrustPhase: eThrustPhase.Boost, guidanceState: eGuidanceState.Memory, lastSource: eFixSource.Receiver };
    const model = ownView(round);
    const card = wpnContactDetails(model, own)!;
    expect(card.fields).toHaveLength(15);
    const values = Object.fromEntries(card.fields.map(f => [f.label, f.value]));
    expect(values).toMatchObject({ TYP: 'OWN TORPEDO', PHASE: 'MID TPN', HEAD: 'SARH MEM', GUIDE: 'MEMORY', LINK: 'NONE', FUSE: 'ARMED', ΔV: 'BOOST 7.00 KM/S' });
    const nav = navContactDetails(model, own)!.fields;
    expect(nav.find(f => f.label === 'PHASE')?.value).toBe('MID SARH MEM TPN');
    const local = ownView({ ...round, mode: eGuidanceMode.Active, aim: { ...round.aim, close: true }, guidanceState: eGuidanceState.Track, homing: 88, thrustPhase: eThrustPhase.Sprint });
    const rows = wpnContactDetails(local, own)!.fields;
    expect(Object.fromEntries(rows.map(f => [f.label, f.value]))).toMatchObject({
        PHASE: 'TERM TPN', HEAD: 'ARH', GUIDE: 'HEAD TRK', LINK: 'NONE', ΔV: 'SPRINT 7.00 KM/S',
    });
    expect(local.torpedoes[0]).not.toHaveProperty('homing');
    expect(local.torpedoes[0]).not.toHaveProperty('virtualHoming');
});

test('command guidance distinguishes a maintained range from ship bearings without revealing the source', () =>
{
    for (const rangeHeld of [true, false])
    {
        const model = ownView({ ...commandRound(), armed: true,
            mode: eGuidanceMode.Command, lastSource: eFixSource.Ship, guidanceState: eGuidanceState.Track,
            lastUpdate: 30, sourceTime: 30, rangedAt: rangeHeld ? 30 : 26, rangeHeld });
        const fields = wpnContactDetails(model, own)!.fields;
        expect(fields.find(f => f.label === 'LINK')?.value).toBe('00:12');
        expect(fields.find(f => f.label === 'AGE')?.value).toBe(rangeHeld ? '00:12 / 00:12' : '00:12 / 00:16');
        expect(fields.find(f => f.label === 'GUIDE')?.value).toBe(rangeHeld ? 'CMD TRK' : 'CMD PSV');
        expect(fields.find(f => f.label === 'PHASE')?.value).toBe(rangeHeld ? 'TERM LP' : 'MID LP');
    }
});

test('CMD telemetry distinguishes command loss from autonomous search on both stations', () => {
  const selection = { kind: 'ownTorpedo', number: 2 } as const;
  for (const mode of [eGuidanceMode.Command, null]) {
    const model = ownView({ ...commandRound(), size: eTubeSize.Heavy, mode });
    const nav = navContactDetails(model, selection)!.fields;
    const wpn = wpnContactDetails(model, selection)!.fields;
    expect(nav.find(row => row.label === 'PHASE')?.value).toBe(mode ? 'INIT CMD LP' : 'INIT NO CMD LP');
    expect(wpn.find(row => row.label === 'PHASE')?.value).toBe('INIT LP');
    expect(wpn.find(row => row.label === 'HEAD')?.value).toBe('NONE');
    expect(wpn.find(row => row.label === 'GUIDE')?.value).toBe(mode ? 'CUE' : 'NO CMD');
    expect(wpn.find(row => row.label === 'TYP')?.value).toBe('OWN TORPEDO');
    expect(wpn.find(row => row.label === 'CLS')?.value).toBe('CMD-3');
  }
});

test('a CMD round waiting after its last point reports that it needs a position', () => {
  const model = ownView({ ...commandRound(), mode: null,
    guidanceState: eGuidanceState.Waiting, lastSource: eFixSource.Ship });
  const fields = wpnContactDetails(model, { kind: 'ownTorpedo', number: 2 })!.fields;
  expect(fields.find(field => field.label === 'GUIDE')?.value).toBe('WAIT POS');
  expect(fields.find(field => field.label === 'HEAD')?.value).toBe('NONE');
});

test('a contact with a place is selected at its place: no line leads to it', () => {
  const view = ownView();
  const at = view.own.pos;
  const held = { ...track, number: 40, mode: eTrackMode.Passive, pos: { x: at.x + 3_000, y: at.y }, sources: [eTrackSource.Infrared] as TrackView['sources'] };
  const firm = { ...track, number: 41, mode: eTrackMode.Tracking, pos: { x: at.x, y: at.y + 3_000 } };
  const plot = { ...view, torpedoes: [], tracks: [held, firm] };
  expect(pickContact(plot, { x: at.x + 3_005, y: at.y + 3 }, 20)).toEqual({ kind: 'track', number: 40 });
  expect(pickContact(plot, { x: at.x + 1_500, y: at.y + 3 }, 20)).toBeNull();
  expect(pickContact(plot, { x: at.x + 3, y: at.y + 1_500 }, 20)).toBeNull();
});

test('labels never overlap: of two contacts at one place only the more important one is labelled', () => {
  const view = { ...ownView(), torpedoes: [], plots: [],
    tracks: [{ ...track, number: 5, pos: { x: 150, y: 50 } }, { ...track, number: 6, pos: { x: 151, y: 50 } }] };
  const cam = { center: { x: 0, y: 0 }, widthPx: 400, heightPx: 200, kmPerPx: 10, followOffset: null };
  const ctx = { save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, stroke() {},
    fillRect: vi.fn(), rect: vi.fn(), lineTo: vi.fn(), fillText: vi.fn() };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, cam, view, { kind: 'track', number: 6 });
  const labels = ctx.fillText.mock.calls.map((call) => call[0]);
  // The selected one wins the place.
  expect(labels).toEqual(['T06']);
});
