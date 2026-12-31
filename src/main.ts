import { Palette } from './game/Palette';
import { BridgeCues } from './game/BridgeCues';
import { eStandardIdentity } from './sim/sensors/enums';
import { courseReached, createFlightForecast, createDefaultFlight, flightDeltaV, flightMassTonnes, routeBudget, setFlightModel, setPilot, setIntegrationMethod, type FlightState } from './sim/ship/flightState';
import { TORPEDO_TYPES } from './sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from './sim/weapons/catalog/TorpedoBlueprint';
import { attachInput, commandBindings, panDirection, type InputHandlers } from './input/input';
import { radarSwitchOrders } from './input/bridgeRadar';
import { followShip, maxKmPerPx, recenterOnShip, screenToWorld, worldToScreen, zoomStep, type Camera } from './render/camera';
import { drawReceiverWarning, drawRwrBearings } from './render/receiverWarning';
import { drawDistress } from './render/distress';
import { pickBase, pickContact, radarSelectionOrder, salvoOrder, tubeOrder, visibleSelection, type ContactSelection } from './game/contactSelection';
import { drawSectorChart } from './render/sectorChart';
import { drawCursorPreview, drawPlot } from './render/plot';
import { drawPursuit } from './render/pursuit';
import { TubeGlass } from './render/TubeGlass';
import { drawGuideLines, drawMissionMarks } from './render/missionMarks';
import { drawTruth } from './render/truth';
import { drawServicePoints, drawTug } from './render/servicePoints';
import { CONTACT_COLORS } from './render/tracks';
import { flightTrackExtension, forecastTargetVelocity } from './game/plotForecast';
import { AstroStation } from './ui/AstroStation';
import { AstroPlot } from './render/AstroPlot';
import { CERES } from './game/ceres/tuning';
import { Passage } from './game/ceres/Passage';
import { advanceSectorFrame, blastCountdown, evacuationCountdown, createCeresRun, openMissions, radioCall, requestService, sendSos, servicePoints, setSectorSimulationRate, tugMark } from './game/sector';
import { createRunOverlay } from './ui/runOverlay';
import { createBridgeEffects } from './ui/effects';
import { HIT_EFFECTS } from './ui/hitEffects';
import { DefenceLamp } from './ui/DefenceLamp';
import { loadPalette } from './ui/displaySettings';
import { createEventLog } from './ui/eventLog';
import { combatFeedback } from './game/combatFeedback';
import { createCombatSounds } from './audio/combatSounds';
import type { Order } from './sim/ship/spaceShip';
import { Pursuit } from './sim/ai/Pursuit';
import { toggleUnit } from './sim/ship/damage';
import { allUnits } from './sim/ship/units';
import { shipView } from './sim/ship/view';
import { encounterTime } from './sim/ship/encounter';
import { createDuelControls } from './ui/duelControls';
import { SensorTuning } from './sim/sensors/SensorTuning';

import { KESTREL_BLUEPRINT } from './sim/blueprints';
import { AdvanceFrameClock, createClock, TICKS_PER_SECOND, type SimulationRate } from './sim/clock';
import { angleOf, length, scale, sub, toBearingDeg, type Vec2 } from './sim/vec';
import { canPursue, createHud, routeFuelText, type HudModel } from './ui/hud';
import { PursuitRange } from './ui/PursuitRange';
import { RadialDisplay } from './ui/RadialDisplay';
import { SandboxSettings } from './ui/sandboxSettings';
import { createBridgeStations } from './ui/bridgeStations';
import { createSupportStations } from './ui/supportStations';
import { createWeaponScope } from './render/weaponScope';
import { OwnVector } from './render/OwnVector';
import { RadarControls } from './sim/sensors/units/RadarControls';
import { type ePilotKind, eFlightModelId } from './sim/flight/enums';
import { orderSpeedLimit } from './sim/flight/speedLimit';
import type { eIntegrationMethod } from './sim/physics/enums';
import { ePowerState } from './sim/ship/enums';

const FORECAST_MINUTES = 15;
const TRACK_STEPS_PER_FRAME = 2400;
const INITIAL_CHART_WIDTH_KM = 20_000;

loadPalette();
const canvas = document.getElementById('plot') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const clock = createClock();
const flightForecast = createFlightForecast();
// Each page load is a new run: the seed comes from the wall clock here, outside the simulation,
// unless the address names one (?seed=N) to replay a run. SETTINGS and the loss screen show it.
const seedParam = Number(new URLSearchParams(location.search).get('seed'));
const runSeed = Number.isInteger(seedParam) && seedParam > 0 ? seedParam >>> 0 : Date.now() >>> 0;
const run = createCeresRun(createDefaultFlight(), runSeed);
const duel = run.duel;
const { player, encounter } = duel;
// Fly through the last waypoint until the captain selects a stop.
player.helm.keepCourse = true;

function issueOrder(order: Order): void {
  if (player.Destroyed) return;
  duel.playerHelm.push(order);
}

function ownPosition(): Vec2 {
  return player.helm.s.pos;
}
let cam: Camera = { center: ownPosition(), kmPerPx: 10, widthPx: 0, heightPx: 0, followOffset: { x: 0, y: 0 },
  maxSpanKm: 2 * run.map.radius_km * (1 + SensorTuning.radar.displayMargin) };

const pad3 = (n: number): string => String(Math.round(n) % 360).padStart(3, '0');
const engine = KESTREL_BLUEPRINT.thruster.engine;
/** Jet power of the point models' drive at full thrust, F·Ve/2 (kN·km/s = MW → GW). */
const POINT_JET_POWER_GW = engine.thrust_kN * engine.exhaustVelocity_kms / 2000;

/** The cruise speed of our ship, km/s: the limit of every order and the middle ring of the WPN scope. */
function cruiseSpeed(): number {
  return Passage.Ceiling(player.blueprint);
}

/** WPN scope right-click: pursue a ranged contact under the pointer, or set course and speed. Our own symbol is STOP. */
function setCourse(p: Vec2, camera: Camera, pace: Vec2): void {
  const contact = pickContact(bridgeView, p, SELECT_RADIUS_PX * camera.kmPerPx, selectedContact);
  if (canPursue(bridgeView, contact)) {
    selectContact(contact);
    pursue(true);
    return;
  }
  astro.Cancel();
  issueOrder(length(pace) > 0 ? { kind: 'course', velocity: scale(pace, cruiseSpeed()) } : { kind: 'stop' });
}

/** Radius of the circle inscribed in the NAV plot, km: an order from it may stop within this view. */
function viewRadiusKm(): number {
  return Math.min(cam.widthPx, cam.heightPx) * cam.kmPerPx / 2;
}

function goTo(p: Vec2, append: boolean, tryPursuit = false): void {
  const contact = tryPursuit ? pickContact(bridgeView, p, SELECT_RADIUS_PX * cam.kmPerPx, selectedContact) : null;
  if (canPursue(bridgeView, contact)) {
    selectContact(contact);
    pursue(true);
    return;
  }
  astro.Cancel();
  issueOrder({ kind: append ? 'addPoint' : 'goTo', point: p, viewRadius_km: viewRadiusKm() });
}

/** A right-click gives an immediate order. The keypad edits the range before committing. */
function pursue(quick = false): void
{
    if (player.Destroyed || bridgeView.navigationEffectiveness < 1 || selectedContact?.kind !== 'track'
        || !canPursue(bridgeView, selectedContact)) return;
    const number = selectedContact.number;
    const track = bridgeView.tracks.find(candidate => candidate.number === number);
    if (!track?.pos) return;
    const current = pursuit();
    if (quick)
    {
        const order = Pursuit.Quick(player, track, current);
        if (order)
        {
            astro.Cancel();
            duel.playerHelm.assist = order;
        }
        return;
    }
    const initial = current?.Matches(track) ? current.Distance(player) : length(sub(track.pos, ownPosition()));
    pursuitRange.Open(number, initial, Pursuit.MinimumRange(player), km =>
    {
        const order = new Pursuit(number, km, track.reference);
        if (player.Destroyed || bridgeView.navigationEffectiveness < 1
            || !canPursue(bridgeView, { kind: 'track', number, reference: track.reference })) return;
        astro.Cancel();
        duel.playerHelm.assist = order;
    }, track.reference);
}

/** The PURSUE order in force, if any. */
function pursuit(): Pursuit | null {
  const assist = duel.playerHelm.assist;
  return assist instanceof Pursuit ? assist : null;
}


function updateFlightSettings(): void
{
    const { model, flight } = player.helm;
    settings.update(model, flight.pilot.kind, flight.integrationMethod);
}

function selectModel(chosen: eFlightModelId): void {
  setFlightModel(player.helm, chosen);
  updateFlightSettings();
}

function selectPilot(kind: ePilotKind): void {
  setPilot(player.helm, kind);
  updateFlightSettings();
}

function selectIntegration(method: eIntegrationMethod): void {
  setIntegrationMethod(player.helm, method);
  updateFlightSettings();
}

function selectSimulationStep(rate: SimulationRate): void {
  setSectorSimulationRate(run, rate);
  settings.updateSimulationStep(rate);
}

/** Selection is shared by both plots and the contact list. */
let selectedContact: ContactSelection = null;
/** A left click selects the nearest contact symbol within this many pixels. */
const SELECT_RADIUS_PX = 14;

const radialDisplay = new RadialDisplay();
let bridgeView = shipView(player, null, encounterTime(encounter), encounter.environment, encounter.snapshot);
let bridgeTug = tugMark(run);

// Keep the old entry available for inspection. A new designation is needed to resume STT after a blackout.
let needsDesignation = false;
function selectContact(contact: ContactSelection): void {
  if (bridgeView.cmsAvailable) needsDesignation = false;
  setSelection(visibleSelection(bridgeView, contact, bridgeTug));
}

function setSelection(contact: ContactSelection): void {
  if (contact?.kind !== selectedContact?.kind || contact?.number !== selectedContact?.number || contact?.reference !== selectedContact?.reference) {
    cancelPlotGesture();
  }
  selectedContact = contact;
}

function selectAt(p: Vec2, camera = cam): void {
  const radius = SELECT_RADIUS_PX * camera.kmPerPx;
  const nav = camera === cam;
  const contact = pickContact(bridgeView, p, radius, selectedContact, nav ? bridgeTug : null);
  selectContact(contact ?? (nav ? pickBase(run.map.bases, p, radius) : null));
}

/** A tube key: launch from that tube at the selected track. */
function fireTube(tube: number): void {
  const order = tubeOrder(bridgeView, selectedContact, tube);
  if (order) issueOrder(order);
}
document.addEventListener('tube-fire', (event) => fireTube((event as CustomEvent<number>).detail));
/** A loader selector on WPN: that tube's loader feeds the chosen type. */
document.addEventListener('tube-load', (event) => {
  const { tube, type } = (event as CustomEvent<{ tube: number; type: TorpedoType }>).detail;
  if (TORPEDO_TYPES.includes(type)) issueOrder({ kind: 'tubeLoad', tube, type });
});

/** Guide lines from our ship to the task marks and the base (MARKS [O]): on by default, so nobody gets lost. */
let guides = true;
/** Optional non-selectable background chart overlays (trade lanes, orbits, unselected dock rings): off by default. */
let chartLines = false;
/** Current pointer position on the NAV canvas in CSS pixels for live PLOT/COURSE preview. */
let plotPointer: Vec2 | null = null;
canvas.addEventListener('pointermove', event => {
  const rect = canvas.getBoundingClientRect();
  plotPointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
});
canvas.addEventListener('pointerleave', () => { plotPointer = null; });

/** Ground truth over the NAV plot (TRUTH [Y]): a developer view, offered in dev builds or with `?dev`. */
const truthAvailable = import.meta.env.DEV || new URLSearchParams(location.search).has('dev');
let truth = false;

/** The plot tool for a touchpad: PLOT adds waypoints on each click, COURSE sets one destination. */
let navTool: 'plot' | 'course' | null = null;

const controls: InputHandlers = {
  goTo,
  select: selectAt,
  coast() { astro.Cancel(); issueOrder({ kind: 'coast' }); },
  plotTool() { navTool = navTool === 'plot' ? null : 'plot'; },
  toggleGuides() { guides = !guides; },
  toggleTruth() { if (truthAvailable) truth = !truth; },
  toggleSpectrumHistory() { hud.toggleSpectrumHistory(); },
  toggleVesselFilter() { hud.toggleVesselFilter(); },
  courseTool() { navTool = navTool === 'course' ? null : 'course'; },
  pursue,
  activeTool() { return navTool; },
  clearTool() { navTool = null; },
  stop() { astro.Cancel(); issueOrder({ kind: 'stop' }); },
  toggleCourse() { issueOrder({ kind: 'toggleCourse' }); },
  toggleRadar() { for (const order of radarSwitchOrders(bridgeView.radar)) issueOrder(order); },
  nextChannel() { issueOrder({ kind: 'channel', channel: (player.sensors.radar.channel + 1) % SensorTuning.radar.channels }); },
  toggleMti() { issueOrder({ kind: 'mti', on: !player.sensors.radar.mti }); },
  toggleTransponder() { issueOrder({ kind: 'transponder', on: !player.transponder.On }); },
  toggleJammer() { issueOrder({ kind: 'jammer', on: !player.ew.jammer }); },
  startDrfm() { issueOrder({ kind: 'drfm' }); },
  dropChaff() { issueOrder({ kind: 'chaff' }); },
  clearMemory() { issueOrder({ kind: 'clearMemory' }); },

  // SALVO: every ready tube fires at the selected track, one after another (WEAPON_TUNING.tubes).
  startSalvo() {
    const order = salvoOrder(bridgeView, selectedContact);
    if (order) issueOrder(order);
  },
  endSalvo() {},
  setWarp(w) {
    navTool = null;
    clock.warp = w;
  },
  // CENTER SHIP toggles following: on, the plot centres on the ship and follows it; off, it stays put.
  recenter: () => (cam = cam.followOffset !== null ? { ...cam, followOffset: null } : recenterOnShip(cam, ownPosition())),
  fireTube: (tube) => fireTube(tube),
  zoom(direction) {
    if (stations.active === 'station-weapon') scope.zoom(direction);
    else if (stations.active === 'station-astrogation') astro.Zoom(direction);
    else if (stations.active === 'station-navigation') cam = zoomStep(cam, direction);
  },
  openModels() {
    cancelPlotGesture();
    settings.openModels(player.helm.model, selectModel);
  },
  openMass() {
    cancelPlotGesture();
    settings.openMass(player.helm.model, selectModel);
  },
  openPilots() {
    cancelPlotGesture();
    settings.openPilots(player.helm.model, player.helm.flight.pilot.kind, selectPilot);
  },
  openIntegration() {
    cancelPlotGesture();
    settings.openIntegration(player.helm.flight.integrationMethod, selectIntegration);
  },
  openSimulationStep() {
    cancelPlotGesture();
    settings.openSimulationStep(run.simulationRate, selectSimulationStep);
  },
};

const topbar = document.getElementById('topbar')!;
const commands = commandBindings(controls);
const plotToolsElement = document.getElementById('plot-tools')!;
const hud = createHud(
  document.getElementById('bridge-readouts')!,
  plotToolsElement,
  document.getElementById('panel')!,
  commands,
  controls.setWarp,
  selectContact,
);
plotToolsElement.querySelector<HTMLButtonElement>('#hud-lanes')?.addEventListener('click', () => {
  chartLines = !chartLines;
});
const settings = new SandboxSettings(document.getElementById('bridge-settings')!, commands, () => cancelPlotGesture(), truthAvailable, run.seed);
const pursuitRange = new PursuitRange(document.getElementById('hud-pursue') as HTMLButtonElement);
updateFlightSettings();
settings.updateSimulationStep(run.simulationRate);
const bridgeCues = new BridgeCues();
const effects = createBridgeEffects(document.getElementById('app')!);
const glass = new TubeGlass();
const defenceLamp = new DefenceLamp();
// NEW RUN starts a fresh sector: a replayed seed is dropped from the address.
const showRunOver = createRunOverlay(document.getElementById('app')!, () => {
  const url = new URL(location.href);
  url.searchParams.delete('seed');
  location.assign(url);
});
const updateMission = createDuelControls(topbar, document.getElementById('station-communication')!, {
  request: (kind) => requestService(run, kind),
  report: (call) => radioCall(run, call, selectedContact?.kind === 'track' ? selectedContact.number : null),
  selectedTrack: () => (selectedContact?.kind === 'track' ? selectedContact.number : null),
  sos: () => sendSos(run),
  chart: () => astro.ShowOrder(),
  plot: () => astro.PlotOrder(),
});
const playHitSounds = createCombatSounds(
  document.querySelector<HTMLButtonElement>('#hud-sound')!,
  document.querySelector<HTMLButtonElement>('#combat-sound')!,
);
const support = createSupportStations(document.getElementById('station-engineering')!, unit => toggleUnit(player, unit));
const engineeringTab = document.getElementById('tab-engineering')!;
const scopeRange = document.querySelector<HTMLSelectElement>('#scope-range')!;
const scope = createWeaponScope(document.querySelector<HTMLCanvasElement>('#weapon-scope')!, {
  range: document.querySelector<HTMLSelectElement>('#scope-range')!,
  zoomIn: document.querySelector<HTMLButtonElement>('#scope-zoom-in')!,
  zoomOut: document.querySelector<HTMLButtonElement>('#scope-zoom-out')!,
  echoes: document.querySelector<HTMLButtonElement>('#scope-echoes')!,
  vectors: document.querySelector<HTMLButtonElement>('#scope-vectors')!,
}, glass, selectAt, setCourse);
const updateLog = createEventLog(document.getElementById('panel')!);
// The planning desks open at ×1. The local plot and scope resume ×60.
const stations = createBridgeStations((next) => {
  cancelPlotGesture();
  pursuitRange.Close();
  clock.warp = next === 'station-navigation' || next === 'station-weapon' ? 60 : 1;
});
const astro = new AstroStation(run, id => {
  navTool = null;
  stations.show(id);
}, viewRadiusKm);
const cancelPlotGesture = attachInput(canvas, () => cam, (c) => (cam = c), controls, stations.shortcutAvailable,
  ...document.querySelectorAll<HTMLButtonElement>('button[data-role="fire"]'));
// COM opens on the current order at ×1. The captain can read the briefing separately.
stations.show('station-communication');

function resize(): void {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return;
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const scale = cam.widthPx === 0 ? INITIAL_CHART_WIDTH_KM / r.width : cam.kmPerPx;
  cam = { ...cam, widthPx: r.width, heightPx: r.height };
  cam = { ...cam, kmPerPx: Math.min(scale, maxKmPerPx(cam)) };
}
new ResizeObserver(resize).observe(canvas);
resize();

function pointOrderText(point: FlightState): string {
  const chase = point === player.helm ? pursuit() : null;
  if (chase) {
    const track = bridgeView.tracks.find(t => chase.Matches(t));
    const label = `${chase.Holding ? 'HOLD' : 'PURSUE'} T${String(chase.Track).padStart(2, '0')}`;
    if (!Pursuit.HasFix(track)) return 'PURSUE T' + String(chase.Track).padStart(2, '0') + ' / NO FIX';
    const d = sub(track.pos, point.s.pos);
    return `${label} / SET ${chase.Distance(player)} km / R ${length(d).toFixed(0)} km`;
  }
  if (point.orderKind === 'stop') return 'STOP';
  if (point.course) {
    const course = `${pad3(toBearingDeg(angleOf(point.course)))} / ${length(point.course).toFixed(2)} km/s`;
    return `${courseReached(point) ? 'KEEP COURSE' : 'COURSE'} ${course}`;
  }
  const r = point.route;
  if (!r) return 'COAST';
  if (r.finished) return `KEEP COURSE ${pad3(toBearingDeg(angleOf(point.s.vel)))}`;
  if (r.cruise?.rejoining && r.legOrder?.goal.arrive) {
    return `JOIN COURSE ${pad3(toBearingDeg(angleOf(r.legOrder.goal.arrive)))}`;
  }
  const d = sub(r.points[r.index], point.s.pos);
  const leg = r.points.length > 1 ? `ROUTE ${r.index + 1}/${r.points.length} / ` : 'GO TO ';
  return `${leg}${pad3(toBearingDeg(angleOf(d)))} / ${length(d).toFixed(0)} km`;
}

let lastFrame = performance.now();
const fpsBadge = document.getElementById('hud-fps');
let fpsWindowStart = lastFrame;
let fpsFrames = 0;
/** The clock went to ×60 once when our ship was lost. */
let lossWarped = false;
document.addEventListener('visibilitychange', () => {
  // Browsers can suspend animation frames for the entire hidden interval.
  lastFrame = performance.now();
  fpsWindowStart = lastFrame;
  fpsFrames = 0;
  clock.accumulator = 0;
});

/** Held pan keys move the view by this share of its width per real second. */
const KEY_PAN_PER_SECOND = 0.5;

function frame(now: number): void {
  fpsFrames++;
  const fpsElapsed = now - fpsWindowStart;
  if (fpsElapsed >= 500) {
    if (fpsBadge && !fpsBadge.hidden) {
      const fps = Math.round(fpsFrames * 1000 / fpsElapsed);
      const ms = (fpsElapsed / fpsFrames).toFixed(1);
      fpsBadge.textContent = `${fps} FPS`;
      fpsBadge.title = `Render frame rate: ${fps} FPS (${ms} ms/frame)`;
      fpsBadge.dataset.level = fps < 30 ? 'alarm' : fps < 50 ? 'warn' : 'ok';
    }
    fpsWindowStart = now;
    fpsFrames = 0;
  }
  const pan = panDirection();
  if (stations.active === 'station-navigation' && (pan.x !== 0 || pan.y !== 0)) {
    const step = KEY_PAN_PER_SECOND * cam.widthPx * cam.kmPerPx * Math.min(0.1, (now - lastFrame) / 1000);
    cam = { ...cam, followOffset: null, center: { x: cam.center.x + pan.x * step, y: cam.center.y + pan.y * step } };
  }
  const steps = AdvanceFrameClock(clock, lastFrame, now, document.hidden, run.simulationRate);
  lastFrame = now;
  if (steps > 0) {
    const order = needsDesignation ? null : radarSelectionOrder(bridgeView, selectedContact);
    if (order) issueOrder(order);
  }
  const signals = advanceSectorFrame(run, steps);
  const feedback = combatFeedback(encounter, player.id);
  const cues = bridgeCues.Read(encounter, player.id, signals, feedback);
  effects.ingest(cues, now);
  // Our ship lost but the run not yet over: the clock runs at ×60 until the end comes.
  if (player.Destroyed && !run.over && !lossWarped) {
    lossWarped = true;
    clock.warp = 60;
  }
  const point = player.helm;
  const time = encounterTime(encounter);

  cam = followShip(cam, ownPosition());
  const horizon = FORECAST_MINUTES * 60 * run.simulationRate;
  const forecast = flightForecast.updateWithEnd(point, point.version, horizon, TRACK_STEPS_PER_FRAME);
  // While correcting a late KEEP turn the last marker is already astern.
  const route = point.route?.cruise?.rejoining ? { ...point.route, finished: true } : point.route;
  const budget = routeBudget(point, forecast);
  // A course order names its velocity. Any other order shows it in the flown preview.
  const targetVelocity = point.course ? { velocity: point.course, speedingUp: length(point.course) > length(point.s.vel), open: false }
    : point.orderKind === 'coast' ? null : forecastTargetVelocity(forecast.points, length(point.s.vel), point.dt, forecast.stopped);
  const view = shipView(player, budget, time, encounter.environment, encounter.snapshot);
  radialDisplay.Update(view.tracks);
  if (!view.cmsAvailable) needsDesignation = true;
  bridgeView = view;
  glass.Tears = HIT_EFFECTS.tear;
  glass.Folds = HIT_EFFECTS.tube;
  glass.Observe(view.power, now);
  if (cues.damage) glass.Strike(now);
  bridgeTug = tugMark(run);
  // RANGE follows the display, as the RANGE control of a marine radar: the NAV zoom (the plot's
  // half-diagonal) or the WPN scope's range. The search frame shortens with it.
  const displayRange = stations.active === 'station-navigation' ? cam.kmPerPx * Math.hypot(cam.widthPx, cam.heightPx) / 2
    : stations.active === 'station-weapon' ? Number(scopeRange.value) : view.radar.range_km;
  const wantedRange = Math.min(SensorTuning.radar.maxRange_km, Math.max(RadarControls.MinimumRange_km, displayRange));
  if (Math.abs(wantedRange - view.radar.range_km) > 0.02 * view.radar.range_km) issueOrder({ kind: 'radarRange', km: wantedRange });
  if (steps > 0) setSelection(visibleSelection(view, selectedContact, bridgeTug));
  if (pursuitRange.Track !== null && (player.Destroyed || view.navigationEffectiveness < 1
      || !selectedContact || !pursuitRange.Matches(selectedContact.number, selectedContact.reference)
      || !canPursue(view, selectedContact))) pursuitRange.Close();
  if (stations.active === 'station-astrogation') astro.Update(time);
  if (stations.active === 'station-navigation') {
    astro.UpdateDraft();
    let target = route && !route.finished ? route.points[route.index] : null;
    if (!route && point.orderKind === 'stop' && forecast.stopped) target = forecast.end.s.pos;
    // No power, no plot: the chart goes dark until the reactor restarts or the plant is back.
    if (glass.Dark) glass.DrawDark(ctx, cam.widthPx, cam.heightPx, now);
    else {
      const pathClock = run.simulationRate === TICKS_PER_SECOND && encounter.timeTicks === point.tick
        ? undefined : { start: encounter.timeTicks, step: TICKS_PER_SECOND / run.simulationRate };
      const toolsHeight = plotToolsElement.offsetHeight;
      const labels = drawPlot(ctx, cam, view, forecast.points, target, point.orderKind === 'goTo' ? route : null, flightTrackExtension(forecast), selectedContact, pathClock, captions => {
        drawSectorChart(ctx, cam, run.map, captions, selectedContact?.kind === 'base' ? selectedContact.number : null,
          { base: 0, radius_km: CERES.stationRadius }, view.charted, run.ceres.Chart, chartLines);
        drawMissionMarks(ctx, cam, openMissions(run), captions);
        const services = servicePoints(run);
        drawServicePoints(ctx, cam, services, captions);
        drawTug(ctx, cam, bridgeTug, captions, selectedContact?.kind === 'tug');
        const chase = pursuit();
        const editing = pursuitRange.Track !== null;
        const fix = view.tracks.find(t => editing ? t.number === pursuitRange.Track : chase?.Matches(t));
        const radius = editing ? pursuitRange.Preview : chase?.Distance(player);
        if (Pursuit.HasFix(fix) && radius != null) {
          drawPursuit(ctx, cam, fix.pos, Pursuit.Point(view.own.pos, fix.pos, radius), radius, editing);
        }
        if (guides) {
          drawGuideLines(ctx, cam, player.helm.s.pos, [
            ...openMissions(run).filter((mission) => mission.point || mission.route?.length)
              .map((mission) => ({ pos: (mission.point ?? mission.route![0]), label: mission.marker ?? mission.title, color: Palette.Teal })),
            { pos: run.map.bases[0].pos, label: run.map.bases[0].name.toUpperCase(), color: CONTACT_COLORS[eStandardIdentity.Friend] },
            ...[...services, ...(bridgeTug ? [bridgeTug] : [])].map((point) => ({ pos: point.pos, label: point.label, color: CONTACT_COLORS[eStandardIdentity.Friend] })),
          ]);
        }
        const draft = astro.Draft;
        if (draft.length) {
          const label = draft.length === 1 ? 'DRAFT' : 'DRAFT 1/' + draft.length;
          drawGuideLines(ctx, cam, player.helm.s.pos, [{ pos: draft[0], label, color: Palette.Amber }]);
          AstroPlot.DrawRoute(ctx, cam, player.helm.s.pos, draft);
        }
        if (truth) drawTruth(ctx, cam, encounter, player, time);
        drawDistress(ctx, cam, view.own.pos, view.distress, now);
        drawRwrBearings(ctx, worldToScreen(cam, view.own.pos), view, Math.hypot(cam.widthPx, cam.heightPx) * 2, HIT_EFFECTS.running ? now : undefined);
        if (navTool && plotPointer) {
          const anchor = navTool === 'plot' && route && !route.finished && route.points.length
            ? route.points[route.points.length - 1] : view.own.pos;
          drawCursorPreview(ctx, cam, anchor, screenToWorld(cam, plotPointer), navTool);
        }
      }, toolsHeight);
      effects.drawBursts(ctx, cam, now, undefined, toolsHeight, labels);
      // The warning box and contact captions both follow the controls when they wrap.
      drawReceiverWarning(ctx, view, undefined, toolsHeight + 7);
      glass.Finish(ctx, cam.widthPx, cam.heightPx, now);
    }
  } else if (stations.active === 'station-weapon') {
    const ordered = point.course ? angleOf(point.course) : route && !route.finished ? OwnVector.Toward(point.s.pos, route.points[route.index]) : null;
    scope.draw(view, selectedContact, now, HIT_EFFECTS.running,
      { ordered, target: targetVelocity?.velocity ?? null, cruise: cruiseSpeed(), deltaV: flightDeltaV(point) },
      (scopeContext, camera, radius, labels) => effects.drawBursts(scopeContext, camera, now, radius, 0, labels));
  }
  const dvFull = flightDeltaV(point, KESTREL_BLUEPRINT.propellant.capacity_t);
  let verniers: HudModel['verniers'];
  if (point.model === eFlightModelId.M7 || point.model === eFlightModelId.M8) {
    verniers = {
      translation: point.rcsTranslation,
      torque: point.rcsTorque,
    };
  }
  const instruments: HudModel = {
    mass: flightMassTonnes(point),
    dv: flightDeltaV(point),
    dvFull,
    verniers,
    order: pointOrderText(point),
    routeFuel: routeFuelText(point, budget),
    routeFuelWarning: !!budget?.firstIssue,
    accel: point.accel,
    mainAccelMax: point.flight.propulsion.accelNow(point.s.propellant),
    viewLimit: orderSpeedLimit(point.flight.view(point.s).accel, viewRadiusKm(), run.duel.encounter.cruiseDistance_km ?? Infinity),
    targetVelocity,
    power: point.thrust * point.exhaustFactor * POINT_JET_POWER_GW,
    powerMax: POINT_JET_POWER_GW,
    course: point.keepCourse,
    pursuit: pursuit() !== null,
    tool: navTool,
    guides,
    chartLines,
    truth: truthAvailable ? truth : undefined,
    selected: selectedContact,
    bases: run.map.bases,
    tug: bridgeTug,
    defending: defenceLamp.Observe(cues.fire || view.weapons.pds.firing, now),
  };
  updateMission(feedback, now, run, time);
  updateLog(feedback, run.bulletins);
  showRunOver(run);
  playHitSounds(cues);
  playHitSounds.seeker(view.rwr.seeker || view.rwr.launch);
  playHitSounds.scram(view.power === ePowerState.Scram && !player.Destroyed && !run.over);
  // Our own beacon keys the same Morse call on the open channel as any other.
  playHitSounds.distress([...view.distress.map((beacon) => beacon.id), ...(player.beacon.On ? [player.id] : [])]);
  hud.update(view, clock.warp, cam, instruments);
  if (stations.active === 'station-engineering') {
    support.updateEngineering(player, view, instruments, blastCountdown(run), evacuationCountdown(run), run.docked && !player.Destroyed);
  }
  const damaged = !player.Destroyed && allUnits(player.units).some(unit => unit.worn);
  if (engineeringTab.hasAttribute('data-alert') !== damaged) {
    engineeringTab.toggleAttribute('data-alert', damaged);
    engineeringTab.setAttribute('aria-label', damaged ? 'Engineering, damaged equipment' : 'Engineering');
    if (damaged) engineeringTab.title = 'Damaged equipment';
    else engineeringTab.removeAttribute('title');
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
