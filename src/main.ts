import { Palette } from './game/Palette';
import { BridgeCues } from './game/BridgeCues';
import { eStandardIdentity } from './sim/sensors/enums';
import { createFlightForecast, createDefaultFlight, routeBudget, setFlightModel, setPilot, setIntegrationMethod } from './sim/ship/flightState';
import { TORPEDO_TYPES } from './sim/weapons/catalog/TorpedoCatalogue';
import { attachInput, commandBindings, panDirection, type InputHandlers } from './input/input';
import { radarSwitchOrders } from './input/bridgeRadar';
import { followShip, maxKmPerPx, recenterOnShip, screenToWorld, worldToScreen, zoomStep, type Camera } from './render/camera';
import { drawReceiverWarning, drawRwrBearings } from './render/receiverWarning';
import { drawDistress } from './render/distress';
import { canPursue, pickBase, pickContact, radarSelectionOrder, salvoOrder, tubeOrder, visibleSelection, weaponControls, type ContactSelection } from './game/contactSelection';
import { roundInbound } from './game/bridgeWarnings';
import { FleetPicture } from './game/FleetPicture';
import { ShotWorth } from './game/ShotWorth';
import { drawSectorChart } from './render/sectorChart';
import { drawCursorPreview, drawPlot } from './render/plot';
import { drawPursuit } from './render/pursuit';
import { TubeGlass } from './render/TubeGlass';
import { drawGuideLines, drawMissionMarks } from './render/missionMarks';
import { drawTruth } from './render/truth';
import { FleetZones } from './render/FleetZones';
import { drawServicePoints, drawTug } from './render/servicePoints';
import { CONTACT_COLORS } from './render/tracks';
import { flightTrackExtension } from './game/plotForecast';
import { TargetForecast } from './game/TargetForecast';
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
import { combatFeedback } from './game/combatFeedback';
import { createCombatSounds } from './audio/combatSounds';
import { SoundSwitches } from './audio/SoundSwitches';
import type { Order } from './sim/ship/spaceShip';
import { Pursuit } from './sim/ai/Pursuit';
import { toggleUnit } from './sim/ship/damage';
import { allUnits } from './sim/ship/units';
import { shipView } from './sim/ship/view';
import { encounterTime } from './sim/ship/encounter';
import { ComStation } from './ui/ComStation';
import { SensorTuning } from './sim/sensors/SensorTuning';

import { AdvanceFrameClock, createClock, TICKS_PER_SECOND, type SimulationRate } from './sim/clock';
import { angleOf, length, scale, sub, type Vec2 } from './sim/vec';
import { Bridge } from './ui/Bridge';
import { eBridgeStation } from './ui/enums';
import { FrameMeter } from './ui/FrameMeter';
import { FlightReadout } from './ui/models/FlightReadout';
import { OrderLine } from './ui/models/OrderLine';
import { PursuitRange } from './ui/PursuitRange';
import { RadialDisplay } from './ui/RadialDisplay';
import { SandboxSettings } from './ui/sandboxSettings';
import { StationDeck } from './ui/StationDeck';
import { createSupportStations } from './ui/supportStations';
import { createWeaponScope } from './render/weaponScope';
import { OwnVector } from './render/OwnVector';
import { RadarControls } from './sim/sensors/units/RadarControls';
import type { ePilotKind, eFlightModelId } from './sim/flight/enums';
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
const targetForecast = new TargetForecast();
const fleetPicture = new FleetPicture();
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

/** The number of the selected track, for the calls and the weapons. */
function selectedTrack(): number | null {
  return selectedContact?.kind === 'track' ? selectedContact.number : null;
}

/** A tube key: launch from that tube at the selected track. */
function fireTube(tube: number): void {
  const order = tubeOrder(bridgeView, selectedContact, tube);
  if (order) issueOrder(order);
}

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
  toggleSpectrumHistory() { bridge.ToggleSpectrumHistory(); },
  toggleVesselFilter() { bridge.ToggleVesselFilter(); },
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
  // CENTER SHIP toggles following: on, the plot centres on the ship and follows it; off, it stays put.
  recenter: () => (cam = cam.followOffset !== null ? { ...cam, followOffset: null } : recenterOnShip(cam, ownPosition())),
  fireTube: (tube) => fireTube(tube),
  zoom(direction) {
    if (stations.Active === eBridgeStation.Weapon) scope.zoom(direction);
    else if (stations.Active === eBridgeStation.Map) astro.Zoom(direction);
    else if (stations.Active === eBridgeStation.Navigation) cam = zoomStep(cam, direction);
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

const commands = commandBindings(controls);
const plotToolsElement = document.getElementById('plot-tools')!;
const bridge = new Bridge(commands, {
  Fire: fireTube,
  // The loader of a tube feeds the chosen type.
  Load(tube, type) { if (TORPEDO_TYPES.includes(type)) issueOrder({ kind: 'tubeLoad', tube, type }); },
  Select: selectContact,
  ToggleLanes() { chartLines = !chartLines; },
});
const sounds = new SoundSwitches();
const settings = new SandboxSettings(document.getElementById('bridge-settings')!, commands, sounds, () => cancelPlotGesture(), truthAvailable, run.seed);
const pursuitRange = new PursuitRange(bridge.Order.Pursue.Button);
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
const com = new ComStation(document.getElementById(eBridgeStation.Communication)!, {
  Ask: (request) => run.ceres.Request(request),
  Service: (kind) => requestService(run, kind),
  Report: (call) => radioCall(run, call, selectedTrack()),
  Distress: () => sendSos(run),
  Chart: () => astro.ShowOrder(),
  Plot: () => astro.PlotOrder(),
});
const playHitSounds = createCombatSounds(sounds);
const support = createSupportStations(document.getElementById('station-engineering')!, unit => toggleUnit(player, unit));
const engineeringTab = document.getElementById('tab-engineering')!;
const scope = createWeaponScope(document.querySelector<HTMLCanvasElement>('#weapon-scope')!, {
  range: bridge.Scope.Range, zoomIn: bridge.Scope.ZoomIn, zoomOut: bridge.Scope.ZoomOut, echoes: bridge.Scope.Echoes, vectors: bridge.Scope.Vectors,
}, glass, selectAt, setCourse);
// The station sets the rate of time: NAV and WPN run at ×60, the desks at ×1. The captain has no key for it.
const stations = new StationDeck(bridge.Layouts, (next) => {
  cancelPlotGesture();
  pursuitRange.Close();
  clock.warp = next === eBridgeStation.Navigation || next === eBridgeStation.Weapon ? 60 : 1;
});
const astro = new AstroStation(run, id => {
  navTool = null;
  stations.Show(id as eBridgeStation);
}, viewRadiusKm);
const cancelPlotGesture = attachInput(canvas, () => cam, (c) => (cam = c), controls, (key) => stations.ShortcutAvailable(key),
  ...bridge.SalvoKeys);
// COM opens first, on the order in force and the briefing, at ×1.
stations.Show(eBridgeStation.Communication);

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

let lastFrame = performance.now();
const meter = new FrameMeter(bridge.Header.Frames, lastFrame);
/** The clock went to ×60 once when our ship was lost. */
let lossWarped = false;
document.addEventListener('visibilitychange', () => {
  // Browsers can suspend animation frames for the entire hidden interval.
  lastFrame = performance.now();
  meter.Restart(lastFrame);
  clock.accumulator = 0;
});

/** Held pan keys move the view by this share of its width per real second. */
const KEY_PAN_PER_SECOND = 0.5;

function frame(now: number): void {
  meter.Tick(now);
  const pan = panDirection();
  if (stations.Active === eBridgeStation.Navigation && (pan.x !== 0 || pan.y !== 0)) {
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
  const flight = FlightReadout.Read(point, targetForecast.Read(point, forecast));
  const view = shipView(player, budget, time, encounter.environment, encounter.snapshot);
  radialDisplay.Update(view.tracks);
  if (!view.cmsAvailable) needsDesignation = true;
  bridgeView = view;
  const fleetMarks = fleetPicture.Update(view, run.ceres.FleetReports, time);
  glass.Tears = HIT_EFFECTS.tear;
  glass.Folds = HIT_EFFECTS.tube;
  glass.Observe(view.power, now);
  if (cues.damage) glass.Strike(now);
  bridgeTug = tugMark(run);
  // RANGE follows the display, as the RANGE control of a marine radar: the NAV zoom (the plot's
  // half-diagonal) or the WPN scope's range. The search frame shortens with it.
  const displayRange = stations.Active === eBridgeStation.Navigation ? cam.kmPerPx * Math.hypot(cam.widthPx, cam.heightPx) / 2
    : stations.Active === eBridgeStation.Weapon ? Number(bridge.Scope.Range.value) : view.radar.range_km;
  const wantedRange = Math.min(SensorTuning.radar.maxRange_km, Math.max(RadarControls.MinimumRange_km, displayRange));
  if (Math.abs(wantedRange - view.radar.range_km) > 0.02 * view.radar.range_km) issueOrder({ kind: 'radarRange', km: wantedRange });
  if (steps > 0) setSelection(visibleSelection(view, selectedContact, bridgeTug));
  if (pursuitRange.Track !== null && (player.Destroyed || view.navigationEffectiveness < 1
      || !selectedContact || !pursuitRange.Matches(selectedContact.number, selectedContact.reference)
      || !canPursue(view, selectedContact))) pursuitRange.Close();
  if (stations.Active === eBridgeStation.Map) astro.Update(time);
  if (stations.Active === eBridgeStation.Navigation) {
    astro.UpdateDraft();
    let target = route && !route.finished ? route.points[route.index] : null;
    if (!route && point.orderKind === 'stop' && forecast.stopped) target = forecast.end.s.pos;
    // No power, no plot: the chart goes dark until the reactor restarts or the plant is back.
    if (glass.Dark) glass.DrawDark(ctx, cam.widthPx, cam.heightPx, now);
    else {
      const pathClock = run.simulationRate === TICKS_PER_SECOND && encounter.timeTicks === point.tick
        ? undefined : { start: encounter.timeTicks, step: TICKS_PER_SECOND / run.simulationRate };
      const toolsHeight = plotToolsElement.offsetHeight;
      const labels = drawPlot(ctx, cam, view, forecast.points, target, point.orderKind === 'goTo' ? route : null, flightTrackExtension(forecast), selectedContact, pathClock, (captions, labels) => {
        drawSectorChart(ctx, cam, run.map, captions, selectedContact?.kind === 'base' ? selectedContact.number : null,
          { base: 0, radius_km: CERES.stationRadius }, view.charted, run.ceres.Chart, chartLines);
        drawMissionMarks(ctx, cam, openMissions(run), captions);
        const services = servicePoints(run);
        drawServicePoints(ctx, cam, services, captions);
        drawTug(ctx, cam, bridgeTug, captions, selectedContact?.kind === 'tug');
        FleetZones.Draw(ctx, cam, fleetMarks, time, captions);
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
          ], toolsHeight, labels);
        }
        const draft = astro.Draft;
        if (draft.length) {
          const label = draft.length === 1 ? 'DRAFT' : 'DRAFT 1/' + draft.length;
          drawGuideLines(ctx, cam, player.helm.s.pos, [{ pos: draft[0], label, color: Palette.Amber }], toolsHeight, labels);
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
  } else if (stations.Active === eBridgeStation.Weapon) {
    const ordered = point.course ? angleOf(point.course) : route && !route.finished ? OwnVector.Toward(point.s.pos, route.points[route.index]) : null;
    scope.draw(view, selectedContact, now, HIT_EFFECTS.running,
      { ordered, target: flight.Target?.velocity ?? null, cruise: cruiseSpeed(), deltaV: flight.DeltaV_kms },
      (scopeContext, camera, radius, labels) => effects.drawBursts(scopeContext, camera, now, radius, 0, labels));
  }
  const selected = selectedTrack();
  const weapons = weaponControls(view, selectedContact);
  bridge.Update({
    View: view, Flight: flight, Order: OrderLine.Read(player, view, pursuit(), budget),
    KeepCourse: point.keepCourse, Pursuing: pursuit() !== null, Tool: navTool,
    Selected: selectedContact, Controls: weapons,
    Worth: ShotWorth.Read(player, view.tracks.find(track => track.number === selected), view.weapons.tubeLoads, weapons.tubeFires),
    Defending: defenceLamp.Observe(cues.fire || view.weapons.pds.firing, now),
    Bases: run.map.bases, Tug: bridgeTug, Reports: feedback, Bulletins: run.bulletins,
    Camera: cam, ViewLimit_kms: orderSpeedLimit(point.flight.view(point.s).accel, viewRadiusKm(), run.duel.encounter.cruiseDistance_km ?? Infinity),
    Guides: guides, Lanes: chartLines, Truth: truthAvailable ? truth : null,
    Station: stations.Active, Rate: clock.warp, Now: now,
  });
  com.Update({ Run: run, Time: time, Reports: feedback, Track: selected });
  showRunOver(run);
  playHitSounds(cues);
  playHitSounds.seeker(roundInbound(view));
  playHitSounds.scram(view.power === ePowerState.Scram && !player.Destroyed && !run.over);
  // Our own beacon keys the same Morse call on the open channel as any other.
  playHitSounds.distress([...view.distress.map((beacon) => beacon.id), ...(player.beacon.On ? [player.id] : [])]);
  if (stations.Active === eBridgeStation.Engineering) {
    support.updateEngineering(player, view, flight, blastCountdown(run), evacuationCountdown(run), run.docked && !player.Destroyed);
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
