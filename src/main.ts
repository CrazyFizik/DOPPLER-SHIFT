import { createFlightForecast, createFlightState, createDefaultFlight, flightDeltaV, flightMassTonnes, routeBudget, setFlightStep, setPilot, setIntegrationMethod, type FlightState } from './sim/ship/flightState';
import { TORPEDO_TYPES, type TorpedoType } from './sim/weapons/torpedoBlueprints';
import { attachInput, commandBindings, panDirection, type InputHandlers } from './input/input';
import { radarSwitchOrders } from './input/bridgeRadar';
import { followShip, maxKmPerPx, recenterOnShip, worldToScreen, zoomStep, type Camera } from './render/camera';
import { drawReceiverWarning, drawRwrBearings } from './render/receiverWarning';
import { drawDistress } from './render/distress';
import { pickBase, pickContact, selectedRadarTrack, visibleSelection, weaponControls, type ContactSelection } from './game/contactSelection';
import { drawSectorChart } from './render/sectorChart';
import { drawPlot } from './render/plot';
import { drawPowerLoss } from './render/powerLoss';
import { drawGuideLines, drawMissionMarks, MISSION_COLOR } from './render/missionMarks';
import { drawTruth } from './render/truth';
import { drawServicePoints, drawTug } from './render/servicePoints';
import { CONTACT_COLORS } from './render/tracks';
import { flightTrackExtension, forecastTargetVelocity } from './game/plotForecast';
import { advanceSectorFrame, blastCountdown, evacuationCountdown, createSectorRun, openMissions, radioCall, requestService, SECTOR_TUNING, sendSos, servicePoints, setSectorSimulationRate, tugMark } from './game/sector';
import { createRunOverlay } from './ui/runOverlay';
import { createBridgeEffects } from './ui/effects';
import { createEventLog } from './ui/eventLog';
import { combatFeedback } from './game/combatFeedback';
import { createCombatSounds } from './audio/combatSounds';
import type { Order } from './sim/ship/spaceShip';
import { airReserve, awaitingRepairOrder, isSwitchedOff, leakRate, repairable, repairStack, repairTime, switchable, syncFlightUnits, toggleUnit } from './sim/ship/damage';
import { shipView } from './sim/ship/view';
import { encounterTime } from './sim/ship/encounter';
import { createDuelControls } from './ui/duelControls';
import { SENSOR_TUNING } from './sim/sensors/tuning';

import { KESTREL_BLUEPRINT } from './sim/blueprints';
import { advanceClock, createClock, TICKS_PER_SECOND, type SimulationRate } from './sim/clock';
import { angleOf, length, sub, toBearingDeg, type Vec2 } from './sim/vec';
import { createHud, type HudModel } from './ui/hud';
import { SandboxSettings } from './ui/sandboxSettings';
import { createBridgeStations } from './ui/bridgeStations';
import { createSupportStations } from './ui/supportStations';
import { bindButtons } from './ui/bindButtons';
import { createWeaponScope } from './render/weaponScope';
import { MIN_RADAR_RANGE_KM } from './sim/sensors/radar';
import { type ePilotKind, eFuelFeasibility, eFlightModelId } from './sim/flight/enums';
import type { eIntegrationMethod } from './sim/physics/enums';
import { ePowerState } from './sim/ship/enums';

const FORECAST_MINUTES = 15;
const TRACK_STEPS_PER_FRAME = 2400;
const INITIAL_CHART_WIDTH_KM = 8_000;
/** Space and the on-screen button use the same repeat interval in real time at either warp. */

let model: eFlightModelId = eFlightModelId.M8;

const canvas = document.getElementById('plot') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const points = {
  [eFlightModelId.M1]: createFlightState(eFlightModelId.M1),
  [eFlightModelId.M2]: createFlightState(eFlightModelId.M2),
  [eFlightModelId.M3]: createFlightState(eFlightModelId.M3),
  [eFlightModelId.M4]: createFlightState(eFlightModelId.M4),
  [eFlightModelId.M5]: createFlightState(eFlightModelId.M5),
  [eFlightModelId.M6]: createFlightState(eFlightModelId.M6),
  [eFlightModelId.M7]: createFlightState(eFlightModelId.M7),
  [eFlightModelId.M8]: createDefaultFlight(),
};
// Player helms fly through the last waypoint until the captain selects a stop.
for (const flight of Object.values(points)) flight.keepCourse = true;
const clock = createClock();
const pointForecasts = {
  [eFlightModelId.M1]: createFlightForecast(),
  [eFlightModelId.M2]: createFlightForecast(),
  [eFlightModelId.M3]: createFlightForecast(),
  [eFlightModelId.M4]: createFlightForecast(),
  [eFlightModelId.M5]: createFlightForecast(),
  [eFlightModelId.M6]: createFlightForecast(),
  [eFlightModelId.M7]: createFlightForecast(),
  [eFlightModelId.M8]: createFlightForecast(),
};
// Each page load is a new run: the seed comes from the wall clock here, outside the simulation,
// unless the address names one (?seed=N) to replay a run. COMM and the loss screen show it.
const seedParam = Number(new URLSearchParams(location.search).get('seed'));
const runSeed = Number.isInteger(seedParam) && seedParam > 0 ? seedParam >>> 0 : Date.now() >>> 0;
const run = createSectorRun(points[model], runSeed);
const duel = run.duel;
const { player, encounter } = duel;

function issueOrder(order: Order): void {
  if (player.weapons.destroyed) return;
  duel.playerHelm.push(order);
}

function ownPosition(): Vec2 {
  return points[model].s.pos;
}
let cam: Camera = { center: ownPosition(), kmPerPx: 10, widthPx: 0, heightPx: 0, followOffset: { x: 0, y: 0 },
  maxSpanKm: 2 * run.map.radius_km * (1 + SENSOR_TUNING.radar.displayMargin) };

const pad3 = (n: number): string => String(Math.round(n) % 360).padStart(3, '0');
const engine = KESTREL_BLUEPRINT.thruster.engine;
/** Jet power of the point models' drive at full thrust, F·Ve/2 (kN·km/s = MW → GW). */
const POINT_JET_POWER_GW = engine.thrust_kN * engine.exhaustVelocity_kms / 2000;

/** WPN scope: steer toward a point and keep the course past it (COURSE on), with no stop. */
function setCourse(p: Vec2): void {
  issueOrder({ kind: 'goTo', point: p });
  if (!player.helm.keepCourse) issueOrder({ kind: 'toggleCourse' });
}

function goTo(p: Vec2, append: boolean): void {
  issueOrder({ kind: append ? 'addPoint' : 'goTo', point: p });
}


function selectModel(chosen: eFlightModelId): void {
  model = chosen;
  player.helm = points[model];
  syncFlightUnits(player);
  cam = followShip(cam, ownPosition());
  settings.update(model, points[model].flight.pilot.kind, points[model].flight.integrationMethod);
}

function selectPilot(kind: ePilotKind): void {
  setPilot(points[model], kind);
  settings.update(model, kind, points[model].flight.integrationMethod);
}

function selectIntegration(method: eIntegrationMethod): void {
  setIntegrationMethod(points[model], method);
  settings.update(model, points[model].flight.pilot.kind, method);
}

function selectSimulationStep(rate: SimulationRate): void {
  setSectorSimulationRate(run, rate);
  for (const point of Object.values(points)) setFlightStep(point, 1 / rate);
  settings.updateSimulationStep(rate);
}

/** Selection is shared by both plots and the contact list. */
let selectedContact: ContactSelection = null;
/** A left click selects the nearest contact symbol within this many pixels. */
const SELECT_RADIUS_PX = 14;

let bridgeView = shipView(player, null, encounterTime(encounter), encounter.environment, encounter.torpedoes);

function selectContact(contact: ContactSelection): void {
  contact = visibleSelection(bridgeView, contact);
  if (contact?.kind !== selectedContact?.kind || contact?.number !== selectedContact?.number || contact?.reference !== selectedContact?.reference) {
    cancelPlotGesture();
  }
  selectedContact = contact;
}

function selectAt(p: Vec2, camera = cam): void {
  const radius = SELECT_RADIUS_PX * camera.kmPerPx;
  // Charted bases are on the NAV plot only; a contact over a base wins.
  selectContact(pickContact(bridgeView, p, radius) ?? (camera === cam ? pickBase(run.map.bases, p, radius) : null));
}

/** A tube key: launch from that tube at the selected track. */
function fireTube(tube: number): void {
  if (selectedContact?.kind !== 'track' || !weaponControls(bridgeView, selectedContact).salvoAllowed) return;
  issueOrder({ kind: 'launch', track: selectedContact.number, tube });
}
document.addEventListener('tube-fire', (event) => fireTube((event as CustomEvent<number>).detail));
/** A loader selector on WPN: that tube's loader feeds the chosen type. */
document.addEventListener('tube-load', (event) => {
  const { tube, type } = (event as CustomEvent<{ tube: number; type: TorpedoType }>).detail;
  if (TORPEDO_TYPES.includes(type)) issueOrder({ kind: 'tubeLoad', tube, type });
});

/** Guide lines from our ship to the task marks and the base (MARKS [O]): on by default, so nobody gets lost. */
let guides = true;

/** Ground truth over the NAV plot (TRUTH [Y]): a developer view, offered in dev builds or with `?dev`. */
const truthAvailable = import.meta.env.DEV || new URLSearchParams(location.search).has('dev');
let truth = false;

/** The plot tool for a touchpad: PLOT adds waypoints on each click, COURSE sets one destination. */
let navTool: 'plot' | 'course' | null = null;

const controls: InputHandlers = {
  goTo,
  select: selectAt,
  coast() { issueOrder({ kind: 'coast' }); },
  plotTool() { navTool = navTool === 'plot' ? null : 'plot'; },
  toggleGuides() { guides = !guides; },
  toggleTruth() { if (truthAvailable) truth = !truth; },
  courseTool() { navTool = navTool === 'course' ? null : 'course'; },
  activeTool() { return navTool; },
  clearTool() { navTool = null; },
  stop() { issueOrder({ kind: 'stop' }); },
  toggleCourse() { issueOrder({ kind: 'toggleCourse' }); },
  toggleRadar() { for (const order of radarSwitchOrders(player.sensors.radar)) issueOrder(order); },
  nextChannel() { issueOrder({ kind: 'channel', channel: (player.sensors.radar.channel + 1) % SENSOR_TUNING.radar.channels }); },
  toggleMti() { issueOrder({ kind: 'mti', on: !player.sensors.radar.mti }); },
  toggleTransponder() { issueOrder({ kind: 'transponder', on: !player.transponder.on }); },
  toggleJammer() { issueOrder({ kind: 'jammer', on: !player.ew.jammer }); },
  startDrfm() { issueOrder({ kind: 'drfm' }); },
  dropChaff() { issueOrder({ kind: 'chaff' }); },
  clearMemory() { issueOrder({ kind: 'clearMemory' }); },
  repair() { support.repairSelected(); },

  // SALVO: every ready tube fires at the selected track, one after another (WEAPON_TUNING.tubes).
  startSalvo() {
    if (selectedContact?.kind !== 'track' || !weaponControls(bridgeView, selectedContact).salvoAllowed) return;
    issueOrder({ kind: 'salvo', track: selectedContact.number });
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
    else if (stations.active === 'station-navigation') cam = zoomStep(cam, direction);
  },
  openModels() {
    cancelPlotGesture();
    settings.openModels(model, selectModel);
  },
  openMass() {
    cancelPlotGesture();
    settings.openMass(model, selectModel);
  },
  openPilots() {
    cancelPlotGesture();
    settings.openPilots(model, points[model].flight.pilot.kind, selectPilot);
  },
  openIntegration() {
    cancelPlotGesture();
    settings.openIntegration(points[model].flight.integrationMethod, selectIntegration);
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
const settings = new SandboxSettings(document.getElementById('bridge-settings')!, commands, () => cancelPlotGesture());
settings.update(model, points[model].flight.pilot.kind, points[model].flight.integrationMethod);
settings.updateSimulationStep(run.simulationRate);
const effects = createBridgeEffects(document.getElementById('app')!);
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
});
const playHitSounds = createCombatSounds(document.querySelector<HTMLButtonElement>('#combat-sound')!);
// ENG unit power switches: trials of a ship with any unit out.
const support = createSupportStations(document.getElementById('station-engineering')!, {
  toggle: (unit) => toggleUnit(player, unit),
  switchable: (unit) => switchable(player, unit),
  isOff: (unit) => isSwitchedOff(unit),
}, {
  // REPAIR is an order: the party takes it on the next tick, like every other command.
  repair: (unit) => issueOrder({ kind: 'repair', unit: unit.spec.installationId }),
  repairable: (unit) => repairable(player, unit),
  stack: () => repairStack(player),
  timeLeft: (unit) => repairTime(unit),
  air: () => {
    const drain = 1 - player.units.crew.habitat.effectiveness();
    return { share: player.air, left_s: drain > 0 ? player.air * airReserve(player) / drain : Infinity };
  },
  leak: () => leakRate(player) * 3_600,
  blastIn: () => blastCountdown(run),
  crew: () => ({ status: player.crew.status, count: player.blueprint.payload.crew, evacuationIn: evacuationCountdown(run) }),
});
bindButtons(document.getElementById('station-engineering')!, commands);
const engineeringTab = document.getElementById('tab-engineering')!;
const scopeRange = document.querySelector<HTMLSelectElement>('#scope-range')!;
const scope = createWeaponScope(document.querySelector<HTMLCanvasElement>('#weapon-scope')!, {
  range: document.querySelector<HTMLSelectElement>('#scope-range')!,
  zoomIn: document.querySelector<HTMLButtonElement>('#scope-zoom-in')!,
  zoomOut: document.querySelector<HTMLButtonElement>('#scope-zoom-out')!,
  echoes: document.querySelector<HTMLButtonElement>('#scope-echoes')!,
  vectors: document.querySelector<HTMLButtonElement>('#scope-vectors')!,
}, selectAt, setCourse);
const updateLog = createEventLog(document.getElementById('panel')!);
// COMM is read at ×1; every other station runs the sector at ×60.
const stations = createBridgeStations((next) => {
  cancelPlotGesture();
  clock.warp = next === 'station-communication' ? 1 : 60;
});
const cancelPlotGesture = attachInput(canvas, () => cam, (c) => (cam = c), controls, stations.shortcutAvailable,
  document.querySelector<HTMLButtonElement>('#hud-fire')!);
// The run opens on COMM: the briefing and the first task are read there, at ×1.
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
  if (point.orderKind === 'stop') return 'STOP';
  const r = point.route;
  if (!r) return 'COAST';
  if (r.finished) return `KEEP COURSE ${pad3(toBearingDeg(angleOf(point.s.vel)))}`;
  const d = sub(r.points[r.index], point.s.pos);
  const leg = r.points.length > 1 ? `ROUTE ${r.index + 1}/${r.points.length} · ` : 'GO TO ';
  return `${leg}${pad3(toBearingDeg(angleOf(d)))} / ${length(d).toFixed(0)} km`;
}

function routeFuelText(point: FlightState, budget: ReturnType<typeof routeBudget>): string {
  if (!point.route || !budget) return '';
  const issue = budget.firstIssue;
  if (issue) {
    if (issue.index === point.route.index) return ''; // The active leg has its own status line.
    const reason = issue.feasibility === eFuelFeasibility.InsufficientDeltaV ? 'INSUFFICIENT ΔV' : 'PLAN UNVERIFIED';
    return `LEG ${issue.index + 1} · ${reason}`;
  }
  if (point.route.points.length < 2 || budget.remainingAtEnd == null) return '';
  if (point.model === eFlightModelId.M7 || point.model === eFlightModelId.M8) {
    return `EST. AT ROUTE END · ${budget.remainingAtEnd.toFixed(1)} t H₂`;
  }
  return `EST. AT ROUTE END · ${budget.remainingAtEnd.toFixed(1)} t PROP`;
}

let lastFrame = performance.now();
/** The clock went to ×60 once when our ship was lost. */
let lossWarped = false;
document.addEventListener('visibilitychange', () => {
  // Browsers can suspend animation frames for the entire hidden interval.
  lastFrame = performance.now();
  clock.accumulator = 0;
});

/** Held pan keys move the view by this share of its width per real second. */
const KEY_PAN_PER_SECOND = 0.5;

function frame(now: number): void {
  const pan = panDirection();
  if (stations.active === 'station-navigation' && (pan.x !== 0 || pan.y !== 0)) {
    const step = KEY_PAN_PER_SECOND * cam.widthPx * cam.kmPerPx * Math.min(0.1, (now - lastFrame) / 1000);
    cam = { ...cam, followOffset: null, center: { x: cam.center.x + pan.x * step, y: cam.center.y + pan.y * step } };
  }
  const steps = advanceClock(clock, (now - lastFrame) / 1000, document.hidden, run.simulationRate);
  lastFrame = now;
  if (steps > 0) {
    const radarTrack = selectedRadarTrack(bridgeView, selectedContact);
    if (radarTrack !== bridgeView.lock) issueOrder({ kind: 'lock', track: radarTrack });
  }
  advanceSectorFrame(run, steps);
  // Our ship lost but the run not yet over: the clock runs at ×60 until the end comes.
  if (player.weapons.destroyed && !run.over && !lossWarped) {
    lossWarped = true;
    clock.warp = 60;
  }
  const point = player.helm;
  const time = encounterTime(encounter);

  cam = followShip(cam, ownPosition());
  const horizon = FORECAST_MINUTES * 60 * run.simulationRate;
  const forecast = pointForecasts[model].updateWithEnd(point, point.version, horizon, TRACK_STEPS_PER_FRAME);
  const route = point.route;
  const budget = routeBudget(point, forecast);
  const view = shipView(player, budget, time, encounter.environment, encounter.torpedoes);
  bridgeView = view;
  // RANGE follows the display, as the RANGE control of a marine radar: the NAV zoom (the plot's
  // half-diagonal) or the WPN scope's range. The search frame shortens with it (§3.7).
  const displayRange = stations.active === 'station-navigation' ? cam.kmPerPx * Math.hypot(cam.widthPx, cam.heightPx) / 2
    : stations.active === 'station-weapon' ? Number(scopeRange.value) : view.radar.range_km;
  const wantedRange = Math.min(SENSOR_TUNING.radar.maxRange_km, Math.max(MIN_RADAR_RANGE_KM, displayRange));
  if (Math.abs(wantedRange - view.radar.range_km) > 0.02 * view.radar.range_km) issueOrder({ kind: 'radarRange', km: wantedRange });
  selectContact(visibleSelection(view, selectedContact));
  if (stations.active === 'station-navigation') {
    let target = route && !route.finished ? route.points[route.index] : null;
    if (!route && point.orderKind === 'stop' && forecast.stopped) target = forecast.end.s.pos;
    // No power, no plot: the chart goes dark until the reactor restarts or the plant is back.
    if (view.power === ePowerState.Scram || view.power === ePowerState.Down) drawPowerLoss(ctx, cam.widthPx, cam.heightPx, view.power);
    else {
      const pathClock = run.simulationRate === TICKS_PER_SECOND && encounter.timeTicks === point.tick
        ? undefined : { start: encounter.timeTicks, step: TICKS_PER_SECOND / run.simulationRate };
      drawPlot(ctx, cam, view, forecast.points, target, point.orderKind === 'goTo' ? route : null, flightTrackExtension(forecast), selectedContact, pathClock);
      drawSectorChart(ctx, cam, run.map, selectedContact?.kind === 'base' ? selectedContact.number : null, { base: 0, radius_km: SECTOR_TUNING.dockRadius_km });
      drawMissionMarks(ctx, cam, openMissions(run));
      drawServicePoints(ctx, cam, servicePoints(run));
      drawTug(ctx, cam, tugMark(run));
      if (guides) {
        drawGuideLines(ctx, cam, player.helm.s.pos, [
          ...openMissions(run).filter((mission) => mission.point || mission.route?.length)
            .map((mission) => ({ pos: (mission.point ?? mission.route![0]), label: mission.marker ?? mission.title, color: MISSION_COLOR })),
          { pos: run.map.bases[0].pos, label: run.map.bases[0].name.toUpperCase(), color: CONTACT_COLORS.friendly },
          ...[...servicePoints(run), ...(tugMark(run) ? [tugMark(run)!] : [])].map((point) => ({ pos: point.pos, label: point.label, color: CONTACT_COLORS.friendly })),
        ]);
      }
      if (truth) drawTruth(ctx, cam, encounter, player, time);
      effects.drawBursts(ctx, cam, now);
      drawDistress(ctx, cam, view.own.pos, view.rwr.distress, now);
      // Radar warning lines last, over every mark and line: a threat is never hidden.
      drawRwrBearings(ctx, worldToScreen(cam, view.own.pos), view, Math.hypot(cam.widthPx, cam.heightPx) * 2);
      // The warning box last of all, top left under the plot keys (they wrap on a narrow plot).
      drawReceiverWarning(ctx, view, undefined, plotToolsElement.offsetHeight + 7);
    }
  } else if (stations.active === 'station-weapon') {
    scope.draw(view, selectedContact, route && !route.finished ? route.points[route.index] : null);
  }
  const dvFull = flightDeltaV(point, KESTREL_BLUEPRINT.propellant.capacity_t);
  let verniers: HudModel['verniers'];
  if (model === eFlightModelId.M7 || model === eFlightModelId.M8) {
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
    targetVelocity: point.orderKind === 'coast' ? null : forecastTargetVelocity(forecast.points, length(point.s.vel), point.dt, forecast.stopped),
    power: point.thrust * POINT_JET_POWER_GW,
    powerMax: POINT_JET_POWER_GW,
    course: point.keepCourse,
    tool: navTool,
    guides,
    truth: truthAvailable ? truth : undefined,
    selected: selectedContact,
    bases: run.map.bases,
  };
  const feedback = combatFeedback(encounter, player.id);
  updateMission(duel.status, feedback, now, run, time);
  updateLog(feedback, run.bulletins);
  showRunOver(run);
  playHitSounds(feedback);
  playHitSounds.seeker(view.rwr.seeker || view.rwr.launch);
  // Our own beacon keys the same Morse call on the open channel as any other.
  playHitSounds.distress([...view.rwr.distress.map((beacon) => beacon.id), ...(player.sosBeacon ? [player.id] : [])]);
  effects.feedback(feedback);
  effects.torpedoes(encounter.torpedoes, player.id, now, encounter.disarmed, encounter.detonations);
  effects.blasts(encounter.blasts, player.id, player.units.avionics.irst.effectiveness() > 0, now);
  hud.update(view, clock.warp, cam, instruments);
  if (stations.active === 'station-engineering') support.updateEngineering(player.units, view, instruments);
  // ENG lights up, as COMM does for a new message, while a DAMAGED unit waits for a REPAIR order.
  const damaged = awaitingRepairOrder(player).length > 0;
  if (engineeringTab.hasAttribute('data-alert') !== damaged) {
    engineeringTab.toggleAttribute('data-alert', damaged);
    engineeringTab.setAttribute('aria-label', damaged ? 'Engineering, damaged equipment' : 'Engineering');
    if (damaged) engineeringTab.title = 'Damaged equipment';
    else engineeringTab.removeAttribute('title');
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
