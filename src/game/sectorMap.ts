// The shared sector chart. The Ceres director updates its orbital berths.
// The fixed scenario below uses data/sector.json and independent random streams.
//
// Use cruising speed to set travel time between bases. For example, a Swift (47 km/s, cruising at
// 0.4–0.8 km/s) works about 35,000 km from its base, so an Earth outpost 70,000–90,000 km out
// reaches the contested band 30,000–50,000 km from New Khiva; a Hardy (48 km/s) runs lanes of
// up to 160,000 km; Burevestnik (200 km/s) crosses to the farthest base in about 20 game hours at
// 3 km/s for 3% of her Δv. Opposing bases lie beyond each other's search radar (60,000 km).
import raw from '../../data/sector.json';
import { checkOneOf, dataError, freezeData } from '../sim/data';
import { GROUP_TEMPLATES, rollGroup } from '../sim/ai/groupTemplates';
import { eGroupTemplate } from '../sim/ai/enums';
import { FLEET_PROJECTS } from '../sim/fleetBlueprints';
import { createRng, mix } from '../sim/rng';
import { eCombatSlot, eFaction, eShipType, eSide } from '../sim/ship/enums';
import { fromAngle, type Vec2 } from '../sim/vec';
import { eBaseKind } from './enums';

/** The fixed scenario uses broad combat slots and exact patrol types. */
export type FormationSlot = eCombatSlot | eShipType.PatrolShip | eShipType.PatrolBoat;

export interface Base {
  /** Index in the chart's base list; New Khiva is 0. */
  readonly id: number;
  readonly name: string;
  readonly kind: eBaseKind;
  /** Who holds it: a base can change hands. */
  side: eSide;
  readonly pos: Vec2;
  /** Orbital velocity in km/s. Fixed installations have zero velocity. */
  velocity?: Vec2;
  /** The installation's own radius, km. */
  readonly radius_km: number;
  /** Groups at home, not in the encounter: each lists its slots, the first leading. */
  garrison: FormationSlot[][];
}

/** A trade lane between two bases, by id. */
export interface Lane {
  readonly from: number;
  readonly to: number;
}

export interface SectorMap {
  /** The bearing from New Khiva into Earth-held space, rad. */
  readonly axis: number;
  readonly radius_km: number;
  readonly bases: Base[];
  readonly lanes: readonly Lane[];
  /** True when every random draw failed validation and the fixed layout was used. */
  readonly fallback: boolean;
}

interface KindSpec {
  readonly side: eSide;
  readonly count: readonly [number, number];
  readonly range_km: readonly [number, number];
  readonly offAxis_deg: readonly [number, number];
  readonly radius_km: number;
  /** Each group's slots; `squadron` stands for a rolled squadron of Swifts. */
  readonly garrison: readonly (readonly (FormationSlot | 'squadron')[])[];
}

export interface SectorTemplate {
  readonly radius_km: number;
  readonly spacing_km: number;
  readonly laneClear_km: number;
  readonly laneMax_km: number;
  readonly retries: number;
  readonly home: { readonly name: string; readonly kind: eBaseKind; readonly radius_km: number };
  readonly kinds: Readonly<Record<eBaseKind, KindSpec>>;
  readonly names: Readonly<Partial<Record<eSide, readonly string[]>>>;
}

const FILE = 'sector.json';
const SLOTS: readonly string[] = [...Object.values(eCombatSlot), eShipType.PatrolShip, eShipType.PatrolBoat, 'squadron'];

function range(path: string, value: unknown, integer = false): [number, number] {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(n => typeof n === 'number' && n >= 0 && (!integer || Number.isInteger(n))) || value[0] > value[1]) {
    dataError(FILE, path, `expected [low, high]${integer ? ', whole numbers' : ''}`);
  }
  return [value[0], value[1]];
}

function positive(path: string, value: unknown): number {
  if (typeof value !== 'number' || !(value > 0)) dataError(FILE, path, 'expected a positive number');
  return value;
}

/** Check data/sector.json and read it into a template. */
export function readSectorTemplate(data: Readonly<Record<string, unknown>>): SectorTemplate {
  const known = ['note', 'radius_km', 'spacing_km', 'laneClear_km', 'laneMax_km', 'retries', 'home', 'kinds', 'names'];
  for (const key of Object.keys(data)) if (!known.includes(key)) dataError(FILE, key, 'unknown field');
  const home = data.home as { name?: unknown; kind?: unknown; radius_km?: unknown } | undefined;
  if (!home || typeof home.name !== 'string') dataError(FILE, 'home.name', 'expected a name');
  const kindsRaw = data.kinds as Record<string, Record<string, unknown>> | undefined;
  if (!kindsRaw) dataError(FILE, 'kinds', 'missing');
  for (const key of Object.keys(kindsRaw)) checkOneOf(FILE, `kinds.${key}`, key, Object.values(eBaseKind));
  const kinds = {} as Record<eBaseKind, KindSpec>;
  for (const kind of Object.values(eBaseKind)) {
    const entry = kindsRaw[kind];
    if (!entry) dataError(FILE, `kinds.${kind}`, 'missing');
    const at = `kinds.${kind}`;
    if (!Array.isArray(entry.garrison)) dataError(FILE, `${at}.garrison`, 'expected a list of groups');
    kinds[kind] = {
      side: checkOneOf(FILE, `${at}.side`, String(entry.side), Object.values(eSide)),
      count: range(`${at}.count`, entry.count, true),
      range_km: range(`${at}.range_km`, entry.range_km),
      offAxis_deg: range(`${at}.offAxis_deg`, entry.offAxis_deg),
      radius_km: positive(`${at}.radius_km`, entry.radius_km),
      garrison: entry.garrison.map((group: unknown, i: number) => {
        if (!Array.isArray(group) || group.length === 0) dataError(FILE, `${at}.garrison[${i}]`, 'expected a list of slots');
        return group.map((slot: unknown, j: number) => checkOneOf(FILE, `${at}.garrison[${i}][${j}]`, String(slot), SLOTS) as FormationSlot | 'squadron');
      }),
    };
  }
  const namesRaw = (data.names ?? {}) as Record<string, unknown>;
  const names: Partial<Record<eSide, readonly string[]>> = {};
  for (const [side, list] of Object.entries(namesRaw)) {
    const key = checkOneOf(FILE, `names.${side}`, side, Object.values(eSide));
    if (!Array.isArray(list) || !list.every(n => typeof n === 'string')) dataError(FILE, `names.${side}`, 'expected a list of names');
    names[key] = list;
  }
  for (const kind of Object.values(eBaseKind)) {
    const side = kinds[kind].side;
    const needed = Object.values(eBaseKind).filter(k => kinds[k].side === side).reduce((sum, k) => sum + kinds[k].count[1], 0);
    if ((names[side]?.length ?? 0) < needed) dataError(FILE, `names.${side}`, `needs at least ${needed} names`);
  }
  const retries = data.retries;
  if (!Number.isInteger(retries) || (retries as number) < 1) dataError(FILE, 'retries', 'expected a whole number above 0');
  return freezeData({
    radius_km: positive('radius_km', data.radius_km),
    spacing_km: positive('spacing_km', data.spacing_km),
    laneClear_km: positive('laneClear_km', data.laneClear_km),
    laneMax_km: positive('laneMax_km', data.laneMax_km),
    retries: retries as number,
    home: { name: home.name, kind: checkOneOf(FILE, 'home.kind', String(home.kind), Object.values(eBaseKind)), radius_km: positive('home.radius_km', home.radius_km) },
    kinds,
    names,
  });
}

export const SECTOR_TEMPLATE = readSectorTemplate(raw);

/** Placement order: the most constrained kinds first. */
const PLACEMENT: readonly eBaseKind[] = [eBaseKind.FleetBase, eBaseKind.NavalBase, eBaseKind.Outpost, eBaseKind.Port];
/** Kinds that trade: lanes run between them. Outposts are pickets. */
const TRADES: ReadonlySet<eBaseKind> = new Set([eBaseKind.FleetBase, eBaseKind.NavalBase, eBaseKind.Port]);
/** A base's position is drawn this many times before the attempt fails. */
const PLACE_TRIES = 24;

const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const between = (random: () => number, [low, high]: readonly [number, number]) => low + (high - low) * random();

/** The distance from `p` to the segment a–b, km. */
export function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const span = dx * dx + dy * dy;
  const k = span > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / span)) : 0;
  return Math.hypot(a.x + k * dx - p.x, a.y + k * dy - p.y);
}

/** Keep the exact PB type through commissioning, even if the fleet has other small craft. */
export function RollPatrolSquadron(random: () => number): eShipType.PatrolBoat[] | null
{
    const boats = rollGroup(GROUP_TEMPLATES[eGroupTemplate.Squadron], random,
        type => type === eShipType.PatrolBoat && FLEET_PROJECTS[eFaction.SolarEmpire][type].length > 0);
    return boats?.map(() => eShipType.PatrolBoat) ?? null;
}

function rollGarrison(spec: KindSpec, random: () => number): FormationSlot[][] {
  return spec.garrison.flatMap(group =>
  {
    const parts = group.map(slot => slot === 'squadron' ? RollPatrolSquadron(random) : [slot]);
    return parts.every(part => part !== null) ? [parts.flat()] : [];
  });
}

/** May a lane run between these two bases: short enough, and clear of New Khiva? */
function laneAllowed(t: SectorTemplate, home: Vec2, a: Base, b: Base): boolean {
  return distance(a.pos, b.pos) <= t.laneMax_km && segmentDistance(home, a.pos, b.pos) >= t.laneClear_km;
}

/**
 * Trade lanes: the shortest network joining every trading base (Prim's tree over the allowed
 * pairs), then each port's nearest Earth terminus if the tree did not already join them.
 */
function buildLanes(t: SectorTemplate, bases: readonly Base[]): Lane[] {
  const home = bases[0].pos;
  const nodes = bases.filter(base => base.id !== 0 && TRADES.has(base.kind));
  const lanes: Lane[] = [];
  const has = (a: number, b: number) => lanes.some(l => (l.from === a && l.to === b) || (l.from === b && l.to === a));
  if (nodes.length === 0) return lanes;
  const joined = new Set([nodes[0].id]);
  for (;;) {
    let best: { a: Base; b: Base; d: number } | null = null;
    for (const a of nodes) {
      if (!joined.has(a.id)) continue;
      for (const b of nodes) {
        if (joined.has(b.id) || !laneAllowed(t, home, a, b)) continue;
        const d = distance(a.pos, b.pos);
        if (!best || d < best.d) best = { a, b, d };
      }
    }
    if (!best) break;
    joined.add(best.b.id);
    lanes.push({ from: best.a.id, to: best.b.id });
  }
  for (const port of nodes.filter(n => n.kind === eBaseKind.Port)) {
    const empire = nodes.filter(n => n.side !== eSide.Neutral && laneAllowed(t, home, port, n))
      .sort((x, y) => distance(x.pos, port.pos) - distance(y.pos, port.pos))[0];
    if (empire && !has(port.id, empire.id)) lanes.push({ from: port.id, to: empire.id });
  }
  return lanes;
}

function homeBase(t: SectorTemplate): Base {
  return { id: 0, name: t.home.name, kind: t.home.kind, side: eSide.Blue, pos: { x: 0, y: 0 }, radius_km: t.home.radius_km, garrison: [] };
}

/** Names for one side, in a seeded order, handed out from the front. */
function namePool(t: SectorTemplate, random: () => number): Partial<Record<eSide, string[]>> {
  const pools: Partial<Record<eSide, string[]>> = {};
  for (const [side, list] of Object.entries(t.names) as [eSide, readonly string[]][]) {
    const names = [...list];
    for (let i = names.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }
    pools[side] = names;
  }
  return pools;
}

/** One random attempt, or null if a base found no room. */
function draw(t: SectorTemplate, axis: number, random: () => number): SectorMap | null {
  const bases: Base[] = [homeBase(t)];
  const names = namePool(t, random);
  for (const kind of PLACEMENT) {
    const spec = t.kinds[kind];
    const count = spec.count[0] + Math.floor(random() * (spec.count[1] - spec.count[0] + 1));
    for (let i = 0; i < count; i++) {
      let pos: Vec2 | null = null;
      for (let tries = 0; tries < PLACE_TRIES && !pos; tries++) {
        const off = between(random, spec.offAxis_deg) * Math.PI / 180 * (random() < 0.5 ? -1 : 1);
        const candidate = fromAngle(axis + off, between(random, spec.range_km));
        if (bases.every(base => distance(base.pos, candidate) >= t.spacing_km)) pos = candidate;
      }
      if (!pos) return null;
      bases.push({ id: bases.length, name: names[spec.side]!.shift()!, kind, side: spec.side, pos, radius_km: spec.radius_km, garrison: rollGarrison(spec, random) });
    }
  }
  return { axis, radius_km: t.radius_km, bases, lanes: buildLanes(t, bases), fallback: false };
}

/**
 * The fixed layout, rotated to the axis: each kind's fewest bases at the middle of its range
 * band, a quarter into its angle band, on both sides of the axis. Used only when every random attempt fails.
 */
function fixedLayout(t: SectorTemplate, axis: number, random: () => number): SectorMap {
  const bases: Base[] = [homeBase(t)];
  const names = namePool(t, random);
  for (const kind of PLACEMENT) {
    const spec = t.kinds[kind];
    const count = Math.max(1, spec.count[0]);
    // A quarter into the band: near enough the axis for a lane to the Earth bases.
    const inner = (spec.offAxis_deg[0] + (spec.offAxis_deg[1] - spec.offAxis_deg[0]) / 4) * Math.PI / 180;
    for (let i = 0; i < count; i++) {
      const off = count === 1 ? spec.offAxis_deg[0] * Math.PI / 180 : inner * (i % 2 === 0 ? 1 : -1);
      const pos = fromAngle(axis + off, (spec.range_km[0] + spec.range_km[1]) / 2);
      bases.push({ id: bases.length, name: names[spec.side]!.shift()!, kind, side: spec.side, pos, radius_km: spec.radius_km, garrison: rollGarrison(spec, random) });
    }
  }
  return { axis, radius_km: t.radius_km, bases, lanes: buildLanes(t, bases), fallback: true };
}

/** Every rule the chart breaks; empty when it is valid. */
export function validateSectorMap(map: SectorMap, t: SectorTemplate = SECTOR_TEMPLATE): string[] {
  const faults: string[] = [];
  const home = map.bases[0];
  if (!home || home.side !== eSide.Blue || distance(home.pos, { x: 0, y: 0 }) > 0) faults.push('New Khiva is not base 0 at the origin');
  for (const [i, a] of map.bases.entries()) {
    if (a.id !== i) faults.push(`${a.name}: id ${a.id} is not its index ${i}`);
    if (distance(a.pos, home.pos) > t.radius_km) faults.push(`${a.name}: beyond the sector radius`);
    for (const b of map.bases.slice(i + 1)) {
      if (distance(a.pos, b.pos) < t.spacing_km) faults.push(`${a.name} and ${b.name}: closer than ${t.spacing_km} km`);
    }
  }
  for (const kind of PLACEMENT) {
    const n = map.bases.filter(base => base.id !== 0 && base.kind === kind).length;
    const [least, most] = t.kinds[kind].count;
    if (n < least) faults.push(`${kind}: ${n} placed, at least ${least} needed`);
    if (n > most) faults.push(`${kind}: ${n} placed, at most ${most} allowed`);
  }
  for (const lane of map.lanes) {
    const a = map.bases[lane.from];
    const b = map.bases[lane.to];
    if (!a || !b) { faults.push(`lane ${lane.from}-${lane.to}: no such base`); continue; }
    if (!laneAllowed(t, home.pos, a, b)) faults.push(`lane ${a.name}-${b.name}: too long or too near New Khiva`);
  }
  // Every trading base is on one network.
  const traders = map.bases.filter(base => base.id !== 0 && TRADES.has(base.kind));
  if (traders.length > 1) {
    const reached = new Set([traders[0].id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const lane of map.lanes) {
        if (reached.has(lane.from) !== reached.has(lane.to)) {
          reached.add(lane.from);
          reached.add(lane.to);
          grew = true;
        }
      }
    }
    for (const base of traders) if (!reached.has(base.id)) faults.push(`${base.name}: on no trade lane`);
  }
  return faults;
}

/** The run's chart: random attempts from separate streams, then the fixed layout. */
export function generateSectorMap(seed: number, t: SectorTemplate = SECTOR_TEMPLATE): SectorMap {
  const axis = 2 * Math.PI * createRng(mix(seed, 200))();
  for (let attempt = 0; attempt < t.retries; attempt++) {
    const map = draw(t, axis, createRng(mix(seed, 201 + attempt)));
    if (map && validateSectorMap(map, t).length === 0) return map;
  }
  return fixedLayout(t, axis, createRng(mix(seed, 200 + t.retries + 1)));
}

/** The base nearest `pos` of the given side, or null. */
export function nearestBase(map: SectorMap, pos: Vec2, side: eSide): Base | null {
  let best: Base | null = null;
  for (const base of map.bases) {
    if (base.side === side && (!best || distance(base.pos, pos) < distance(best.pos, pos))) best = base;
  }
  return best;
}
