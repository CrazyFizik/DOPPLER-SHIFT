import { pilotLabel, PILOT_KINDS } from '../sim/flight/installed';
import { createFlightState } from '../sim/ship/flightState';
import { AdvanceFrameClock, createClock, SIM_DT, WARP_LEVELS } from '../sim/clock';

import type { HullState } from '../sim/flight/hull';
import { add, length, scale, vec, type Vec2 } from '../sim/vec';
import { ComparisonReadout } from './comparisonReadout';
import { goalAt, LAB_ACCEL_LIMIT, plotComparisonRoute, type ComparisonGoal, type ComparisonRoute } from './flightComparison';
import { FlightPlot } from './flightPlot';
import { RouteComparison } from './routeComparison';
import { DEFAULT_INTEGRATION_METHOD, INTEGRATION_METHOD_LABELS, INTEGRATION_METHODS } from '../sim/physics/integrator';
import { eFlightModelId, ePilotKind } from '../sim/flight/enums';
import type { eIntegrationMethod } from '../sim/physics/enums';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const hullSelect = document.getElementById('hull') as HTMLSelectElement;
const pilotSelect = document.getElementById('pilot') as HTMLSelectElement;
const integrationSelect = document.getElementById('integration') as HTMLSelectElement;
const warpSelect = document.getElementById('warp') as HTMLSelectElement;
const course = document.getElementById('course') as HTMLButtonElement;
const ceiling = document.getElementById('ceiling') as HTMLButtonElement;
const compareButton = document.getElementById('compare-pilots') as HTMLButtonElement;
const order = document.getElementById('order')!;
const waypointList = document.getElementById('waypoints')!;
const info = document.getElementById('info')!;
const readout = new ComparisonReadout(compareButton, document.getElementById('compare-label')!,
  document.getElementById('compare-summary')!, document.getElementById('comparison-table') as HTMLTableElement);
const comparison = new RouteComparison();
const clock = createClock();
const warpKeys: string[] = [];
for (const [index, level] of WARP_LEVELS.entries()) {
  const key = String(index + 1);
  warpKeys.push(key);
  warpSelect.add(new Option('×' + level + ' [' + key + ']', String(level)));
}
warpSelect.setAttribute('aria-keyshortcuts', warpKeys.join(' '));
warpSelect.value = String(clock.warp);
let hull: eFlightModelId = eFlightModelId.M3;
let pilot: ePilotKind = ePilotKind.Zem;
let integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD;
for (const method of INTEGRATION_METHODS) {
  let label = INTEGRATION_METHOD_LABELS[method];
  if (method !== DEFAULT_INTEGRATION_METHOD) {
    label += ' · Experimental';
  }
  integrationSelect.add(new Option(label, method));
}
integrationSelect.value = integrationMethod;
let plottedPoints: Vec2[] | null = null;
let keepCourse = false;
// The game's default: commanded main-drive acceleration stays at the full-load value.
let capped = true;
let plot: FlightPlot;
let shownLegs = 0;
let lastFrame = performance.now();

function liveTick(): number {
  return plot.live.route.startTick + plot.live.ticks;
}

function restartPlot(route: ComparisonRoute): void {
  plot = new FlightPlot(canvas, route, pilot);
  plot.resize();
  lastFrame = performance.now();
  clock.accumulator = 0;
}

function coordinates(v: Vec2): string {
  return '(' + v.x.toFixed(2) + ', ' + v.y.toFixed(2) + ')';
}

function accelLimit(): number {
  return capped ? LAB_ACCEL_LIMIT : Infinity;
}

function setTrial(route: ComparisonRoute, title: string): void {
  route = { ...route, integrationMethod, accelLimit: accelLimit() };
  restartPlot(route);
  comparison.setRoute(route);
  readout.update(comparison.state);
  order.textContent = title;
  course.disabled = plottedPoints === null;
  course.setAttribute('aria-pressed', String(keepCourse && !course.disabled));
  showWaypoints(route);
}

function showWaypoints(route: ComparisonRoute): void {
  const resolved = plot.resolvedGoals;
  shownLegs = resolved.length;
  waypointList.replaceChildren();
  for (const [index, goal] of route.goals.entries()) {
    const item = document.createElement('li');
    let arrival = 'arrive ' + coordinates(scale(goal.arrive, 1000)) + ' m/s';
    if (pilot === ePilotKind.Reactive && route.keepCourse !== undefined) {
      const plan = resolved[index];
      const hint = plan?.arrive;
      if (plan?.ballisticVia) {
        arrival = 'coast through waypoint';
      } else if (goal.via) {
        arrival = 'turn at braking distance';
        if (hint) {
          const speed = length(hint) * 1000;
          arrival = speed === 0 ? 'stop before changing course' : 'approach ' + speed.toFixed(1) + ' m/s · ' + arrival;
        }
      } else if (route.keepCourse) {
        arrival = hint ? 'maintain course ' + coordinates(scale(hint, 1000)) + ' m/s' : 'maintain course';
      } else {
        arrival = 'stop';
      }
    }
    item.textContent = coordinates(goal.pos) + ' km · ' + arrival;
    waypointList.append(item);
  }
}

function setPlotted(points: Vec2[], state: HullState, startTick: number, title: string): void {
  plottedPoints = points;
  setTrial(plotComparisonRoute(hull, state, startTick, points, keepCourse, integrationMethod, accelLimit()), title);
}

function east(): void {
  keepCourse = false;
  setPlotted([vec(100, 0)], createFlightState(hull).s, 0, '100 km east · rest to rest');
}

function plotPoint(event: MouseEvent): void {
  const point = plot.pointAt(event.offsetX, event.offsetY);
  if (event.shiftKey) {
    const original = plot.live.route;
    if (plottedPoints) {
      setPlotted([...plottedPoints, point], original.state, original.startTick, 'Plotted route');
    } else {
      const goals = [...original.goals, { pos: point, arrive: vec(0, 0) }];
      setTrial({ ...original, goals }, 'Extended route');
    }
    return;
  }
  setPlotted([point], plot.live.state, liveTick(), 'Plotted route');
}

function toggleCourse(): void {
  if (plottedPoints) {
    const route = plot.live.route;
    keepCourse = !keepCourse;
    setPlotted(plottedPoints, route.state, route.startTick, 'Plotted route');
  }
}

function randomVector(radius: number): Vec2 {
  return vec((2 * Math.random() - 1) * radius, (2 * Math.random() - 1) * radius);
}

function randomRoute(): void {
  plottedPoints = null;
  const state = plot.live.state;
  const goals: ComparisonGoal[] = [];
  for (let i = 0; i < 4; i++) {
    let arrive = vec(0, 0);
    if (i < 3) {
      arrive = randomVector(0.6);
    }
    goals.push({ pos: add(state.pos, randomVector(170)), arrive });
  }
  setTrial({ model: hull, state, startTick: liveTick(), goals }, 'Random route · stop at WP4');
}

function followLeader(): void {
  plottedPoints = null;
  const state = plot.live.state;
  const station = add(add(state.pos, randomVector(120)), vec(10, 0));
  const velocity = randomVector(0.4);
  const goal = { pos: station, vel: velocity, arrive: velocity };
  setTrial({ model: hull, state, startTick: liveTick(), goals: [goal] }, 'Rendezvous · 10 km east of leader');
}

function randomVelocity(): void {
  const live = plot.live;
  const state = { ...live.state, vel: randomVector(0.8) };
  const first = Math.min(live.leg, live.route.goals.length - 1);
  if (plottedPoints) {
    setPlotted(plottedPoints.slice(first), state, liveTick(), 'Plotted route · new velocity');
    return;
  }
  const goals = [];
  for (const goal of live.route.goals.slice(first)) {
    goals.push(goalAt(goal, live.ticks * SIM_DT));
  }
  setTrial({ model: hull, state, startTick: liveTick(), goals }, 'Remaining route · new velocity');
}

function updatePilotOptions(): void {
  pilotSelect.replaceChildren(...PILOT_KINDS.map(kind => new Option(pilotLabel(hull, kind), kind)));
  pilotSelect.value = pilot;
}

function selectHull(): void {
  const selected = Object.values(eFlightModelId).find(model => model === hullSelect.value);
  if (selected === undefined) throw new RangeError('Unsupported flight model: ' + hullSelect.value);
  hull = selected;
  updatePilotOptions();
  const route = plot.live.route;
  if (plottedPoints) {
    setPlotted(plottedPoints, route.state, route.startTick, order.textContent!);
  } else {
    setTrial({ ...route, model: hull }, order.textContent!);
  }
  canvas.focus();
}

function selectPilot(): void {
  const selected = PILOT_KINDS.find(kind => kind === pilotSelect.value);
  if (selected === undefined) throw new RangeError('Unsupported pilot: ' + pilotSelect.value);
  pilot = selected;
  restartPlot(plot.live.route);
  showWaypoints(plot.live.route);
  canvas.focus();
}

function selectIntegration(): void {
  const selected = INTEGRATION_METHODS.find(method => method === integrationSelect.value);
  if (selected === undefined) throw new RangeError('Unsupported integration method: ' + integrationSelect.value);
  integrationMethod = selected;
  plot.setIntegrationMethod(integrationMethod);
  comparison.setRoute(plot.live.route);
  readout.update(comparison.state);
  showWaypoints(plot.live.route);
  canvas.focus();
}

function selectWarp(): void {
  clock.warp = WARP_LEVELS[warpSelect.selectedIndex];
  canvas.focus();
}

/** Switch the acceleration ceiling and replay the trial from its start with the new drive. */
function toggleCeiling(): void {
  capped = !capped;
  ceiling.setAttribute('aria-pressed', String(capped));
  const route = plot.live.route;
  if (plottedPoints) setPlotted(plottedPoints, route.state, route.startTick, order.textContent!);
  else setTrial(route, order.textContent!);
  canvas.focus();
}

function runOrCancel(): void {
  comparison.runOrCancel();
  readout.update(comparison.state);
}

function showOptions(select: HTMLSelectElement): void {
  select.focus();
  try {
    select.showPicker();
  } catch {
    // A browser without the native picker API still gives the focused list keyboard navigation.
  }
}

function shortcuts(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return;
  }
  for (const [index, key] of warpKeys.entries()) {
    if (event.code === 'Digit' + key) {
      warpSelect.selectedIndex = index;
      selectWarp();
      event.preventDefault();
      return;
    }
  }
  switch (event.code) {
    case 'KeyM': showOptions(hullSelect); break;
    case 'KeyP': showOptions(pilotSelect); break;
    case 'KeyI': showOptions(integrationSelect); break;
    case 'KeyE': east(); break;
    case 'KeyG': randomRoute(); break;
    case 'KeyF': followLeader(); break;
    case 'KeyJ': randomVelocity(); break;
    case 'KeyK': toggleCourse(); break;
    case 'KeyL': toggleCeiling(); break;
    case 'KeyR': runOrCancel(); break;
    default: return;
  }
  event.preventDefault();
}

function frame(now: number): void {
  const steps = AdvanceFrameClock(clock, lastFrame, now, document.hidden);
  lastFrame = now;
  for (let i = 0; i < steps; i++) {
    plot.step();
  }
  info.textContent = plot.draw();
  if (pilot === ePilotKind.Reactive && plot.resolvedGoals.length !== shownLegs) showWaypoints(plot.live.route);
  readout.update(comparison.state);
  requestAnimationFrame(frame);
}

canvas.addEventListener('click', plotPoint);
hullSelect.addEventListener('change', selectHull);
pilotSelect.addEventListener('change', selectPilot);
integrationSelect.addEventListener('change', selectIntegration);
warpSelect.addEventListener('change', selectWarp);
document.getElementById('east')!.addEventListener('click', east);
document.getElementById('route')!.addEventListener('click', randomRoute);
document.getElementById('follow')!.addEventListener('click', followLeader);
document.getElementById('kick')!.addEventListener('click', randomVelocity);
course.addEventListener('click', toggleCourse);
ceiling.addEventListener('click', toggleCeiling);
compareButton.addEventListener('click', runOrCancel);
window.addEventListener('keydown', shortcuts);
window.addEventListener('pagehide', function () { comparison.cancel(); });
document.addEventListener('visibilitychange', function () {
  lastFrame = performance.now();
  clock.accumulator = 0;
});
updatePilotOptions();
east();
new ResizeObserver(function () { plot.resize(); }).observe(canvas);
requestAnimationFrame(frame);
