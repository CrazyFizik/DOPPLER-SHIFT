import { expect, test, vi } from 'vitest';
import { createDefaultFlight } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { trackRelation } from '../../src/sim/ship/registry';
import type { Torpedo } from '../../src/sim/weapons/torpedo';
import { emitterOnBearing, pickContact, selectedRadarTrack, visibleSelection, weaponControls } from '../../src/game/contactSelection';
import { contactRows } from '../../src/ui/hud';
import { drawTracks } from '../../src/render/tracks';
import { navContactDetails } from '../../src/ui/navContactCard';
import { eFleetClass, eShipTypeCode, eSide, eRelation } from '../../src/sim/ship/enums';
import { eTrackMode, eTrackStatus, eTrackSource } from '../../src/sim/sensors/enums';
import { eGuidanceMode } from '../../src/sim/weapons/enums';

function munition(id: number, ownerId: number, launchNumber: number): Torpedo {
  return {
    id, ownerId, launchNumber, pos: { x: 100, y: 50 }, vel: { x: 2, y: 0 },
    trackNumber: 99, launched: 30, deltaVLeft: 7, homing: 77, seekerOn: true, type: 'fast', mode: eGuidanceMode.Active, closest: null, burning: false,
    aim: { pos: { x: 200, y: 80 }, vel: { x: 0, y: 0 }, time: 30 },
  };
}

function ownView() {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  return shipView(ship, null, 42, undefined, [munition(7, 1, 2), munition(8, 2, 1)]);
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

test('NAV shows only the track, identity and measured range while WEAPON keeps five readings for the same contacts', () => {
  const view = ownView();
  const ranged = { ...track, pos: { x: view.own.pos.x + 100, y: view.own.pos.y } };
  const ray = { ...track, number: 7, status: eTrackStatus.Tentative as const, pos: null, bearing: Math.PI / 2, sources: [eTrackSource.Esm] as const };
  const rawEcho = { ...ranged, number: 8, status: eTrackStatus.Tentative as const };
  const observed = { ...view, tracks: [ranged, ray, rawEcho] };
  const nav = contactRows(observed, 'navigation');
  const weapon = contactRows(observed);
  expect(nav.map(row => row.selection)).toEqual([sensor, own, { kind: 'track', number: 7 }]);
  expect(nav.map(row => row.selection)).toEqual(weapon.map(row => row.selection));
  expect(nav.map(row => row.cells)).toEqual([
    ['T02 ', '—', '100 km'], ['W02', 'OWN', expect.stringMatching(/^\d[\d,]* km$/)], ['T07?', '—', '—'],
  ]);
  expect(weapon.every(row => row.cells.length === 5)).toBe(true);
  expect(weapon[2].cells).toEqual(['T07?', '000°', '—', '+0.00', '—']);
});

test('the display distinguishes a neutral reply, a remembered pennant and an unidentified contact', () => {
  const civilian = { name: 'Relay Tender', fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS, pennant: 'F31', side: eSide.Neutral } as const;
  expect(trackRelation(eSide.Blue, { iff: civilian })).toBe(eRelation.Neutral);
  expect(trackRelation(eSide.Blue, { iff: null, lastIff: civilian })).toBe(eRelation.Neutral);
  expect(trackRelation(eSide.Blue, { iff: null, declaredSide: eSide.Red })).toBe('hostile');
  expect(trackRelation(eSide.Blue, { iff: null })).toBe('unknown');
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
  const east = { ...track, number: 20, pos: null, bearing: 0 };
  const north = { ...track, number: 21, pos: null, bearing: Math.PI / 2, status: eTrackStatus.Tentative as const };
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
    tracks: [{ ...track, pos: { x: 150, y: 50 }, vel: { x: 1, y: 0 } }] };
  const cam = { center: { x: 0, y: 0 }, widthPx: 400, heightPx: 200, kmPerPx: 10, followOffset: null };
  const ctx = { save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, stroke() {},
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
  const ctx = { globalAlpha: 1, save() {}, restore() {}, fillRect(_x: number, _y: number, width: number) {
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
  expect([far, middle, near].map(({ halo }) => halo.width)).toEqual([10, 12, 14]);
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
    measureText: () => ({ width: 100 }), moveTo: vi.fn(), lineTo: vi.fn(), rect: vi.fn(), fillText: vi.fn() };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, cam, view, sensor);
  expect(ctx.moveTo).toHaveBeenCalledWith(0, 100);
  expect(ctx.lineTo).toHaveBeenCalledWith(400, 100);
  expect(ctx.fillText).toHaveBeenCalledWith('T02 · BEARING ONLY', 206, 94);
  expect(ctx.rect).not.toHaveBeenCalled();
  ctx.fillText.mockClear();
  drawTracks(ctx as unknown as CanvasRenderingContext2D, { ...cam, center: { x: 0, y: 1e5 } }, view, sensor);
  expect(ctx.fillText).not.toHaveBeenCalled();
});

test('actions reflect current track quality, radar and weapon readiness', () => {
  const view = { ...ownView(), tracks: [track] };
  expect(weaponControls(view, sensor)).toMatchObject({ fireReason: '', salvoAllowed: true });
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
  expect(weaponControls({ ...view, tracks: [{ ...track, status: eTrackStatus.Lost }] }, sensor).fireReason).toBe('Track lost');
  view.weapons.tubesReady = 0;
  view.weapons.tubeReadyIn = view.weapons.tubeReadyIn.map(() => 100);
  expect(weaponControls(view, sensor)).toMatchObject({ fireReason: 'Tubes reloading', salvoAllowed: true });
  view.weapons.magazine = 0;
  expect(weaponControls(view, sensor)).toMatchObject({ fireReason: 'Magazine empty', salvoAllowed: false });
  view.weapons.destroyed = true;
  expect(weaponControls(view, sensor).fireReason).toBe('Ship offline');
});

test('a bearing takes only the rounds that can home along it: ARM, never FAST', () => {
  const view = ownView();
  const heard = { ...track, pos: null, sources: [eTrackSource.Esm] as TrackView['sources'] };
  const weapons = { ...view.weapons, tubeLoads: ['fast', 'fast', 'arm', 'arm'] as const, tubeReadyIn: [0, 0, 0, 0], tubesReady: 4 };
  // A transmitter heard by ESM: only the anti-radiation rounds can home on it.
  const controls = weaponControls({ ...view, tracks: [heard], weapons }, sensor);
  expect(controls).toMatchObject({ fireReason: '', salvoAllowed: true, readyForTarget: 2 });
  expect(controls.tubeFires).toEqual([false, false, true, true]);
  // The FAST tubes have no channel to it: lit yellow, they do not fire.
  expect(controls.tubeNoChannel).toEqual([true, true, false, false]);
  const fastOnly = { ...weapons, tubeLoads: ['fast', 'fast', 'fast', 'fast'] as const };
  expect(weaponControls({ ...view, tracks: [heard], weapons: fastOnly }, sensor)).toMatchObject({
    fireReason: 'No range · bearing only: load ARM', salvoAllowed: false,
  });
  // An infrared bearing: the ARM's infrared mode homes on the plume; FAST has none (owner, 06.12).
  const plume = { ...heard, sources: [eTrackSource.Infrared] as TrackView['sources'] };
  expect(weaponControls({ ...view, tracks: [plume], weapons: fastOnly }, sensor)).toMatchObject({ fireReason: 'No range · bearing only: load ARM', salvoAllowed: false });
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

test('a dead-reckoned contact (coasting) cannot be fired on: no sensor holds it', () => {
  const view = ownView();
  const remembered = { ...track, status: eTrackStatus.Coasting as const, mode: eTrackMode.DeadReckoning };
  expect(weaponControls({ ...view, tracks: [remembered] }, sensor)).toMatchObject({
    fireReason: expect.stringMatching(/^Dead reckoning/), salvoAllowed: false,
  });
});

test('an own torpedo card shows its steering law and fuse state; another ship\'s rounds have no card', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const ours = { ...munition(7, 1, 2), mode: eGuidanceMode.Infrared as const };
  const view = (armed: boolean) => shipView(ship, null, 42, undefined, [{ ...ours, armed }, { ...munition(8, 2, 1), armed: true }]);
  const safe = view(false);
  expect(safe.torpedoes).toHaveLength(1);
  expect(safe.torpedoes[0]).toMatchObject({ launchNumber: 2, law: 'proportional', armed: false });
  const field = (v: ReturnType<typeof view>, label: string) =>
    navContactDetails(v, { kind: 'ownTorpedo', number: 2 })?.fields.find((f) => f.label === label)?.value;
  expect(field(safe, 'FUSE')).toBe('Safe');
  expect(field(safe, 'PHASE')).toBe('Terminal, infrared, PN');
  expect(field(view(true), 'FUSE')).toBe('Armed');
  // The enemy round (owner 2, launch 1) is not ours: no card for it.
  expect(navContactDetails(view(true), { kind: 'ownTorpedo', number: 1 })).toBeFalsy();
});

test('a click on the faint line of a PSV contact (held by a bearing) selects it, up to the contact', () => {
  const view = ownView();
  const at = view.own.pos;
  const held = { ...track, number: 40, mode: eTrackMode.Passive, pos: { x: at.x + 3_000, y: at.y }, sources: [eTrackSource.Infrared] as TrackView['sources'] };
  const firm = { ...track, number: 41, mode: eTrackMode.Tracking, pos: { x: at.x, y: at.y + 3_000 } };
  const plot = { ...view, torpedoes: [], tracks: [held, firm] };
  // On the PSV line, halfway out: the contact.
  expect(pickContact(plot, { x: at.x + 1_500, y: at.y + 3 }, 20)).toEqual({ kind: 'track', number: 40 });
  // Beyond the contact the line ends; a tracked contact draws no line at all.
  expect(pickContact(plot, { x: at.x + 4_500, y: at.y + 3 }, 20)).toBeNull();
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
