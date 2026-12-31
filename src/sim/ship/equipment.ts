import hullLayouts from '../../../data/hullLayouts.json';
import engines from '../../../data/engines.json';
import unitModels from '../../../data/unitModels.json';
import { checkOneOf, checkShape, dataError, freezeData, withIds } from '../data';
import { SensorSuite } from '../sensors/catalog/SensorSuite';
import { HULL_SECTIONS } from './subsystem';
import { eSensorUnitKey } from '../sensors/enums';
import { eDriveCode, ePropulsionCycle, type eSection, eStation } from './enums';

export type HullLayoutId = keyof typeof hullLayouts.layouts;
export type SizedUnitRole = keyof typeof unitModels;
export type InstallationId = SizedUnitRole | eSensorUnitKey | 'mainEngine' | 'radar' | 'fireControl' | 'ew' | 'pds' | 'cmee';

const installationIds = [
  'mainEngine', 'rcs', 'tank', 'computer', 'powerPlant', eSensorUnitKey.Cms, eSensorUnitKey.Esm, eSensorUnitKey.Irst, eSensorUnitKey.Pcl, 'radar',
  'fireControl', 'ew', 'bay', 'pds', 'cmee', 'structure', 'habitat', 'comms',
] as const satisfies readonly InstallationId[];
const stations = Object.values(eStation);
const sensorRoles = [eSensorUnitKey.Cms, eSensorUnitKey.Esm, eSensorUnitKey.Irst, eSensorUnitKey.Pcl] as const;

export interface EngineModel {
  id: string;
  name: string;
  description: string;
  cycle: ePropulsionCycle;
  /** Drive class in the Atomic Rockets Drive Table coding. */
  driveCode: eDriveCode;
  /** Relative receiver-band response per unit jet power; a calibrated proxy, not radiative efficiency. */
  plumeResponse: number;
  mass_t: number;
  thrust_kN: number;
  exhaustVelocity_kms: number;
  /** Heat the drive's own radiators reject at full thrust: what neither the exhaust nor the incoming propellant carries away. */
  radiatorHeat_GW: number;
}

checkShape('engines.json', engines, { name: '', description: '', cycle: '', driveCode: '', plumeResponse: 0, mass_t: 0, thrust_kN: 0, exhaustVelocity_kms: 0, radiatorHeat_GW: 0 });
const engineModels: Readonly<Record<string, EngineModel>> = freezeData(Object.fromEntries(
  Object.entries(withIds(engines)).map(([id, engine]) => [id, {
    ...engine, cycle: checkOneOf('engines.json', `${id}.cycle`, engine.cycle, Object.values(ePropulsionCycle)),
    driveCode: checkOneOf('engines.json', `${id}.driveCode`, engine.driveCode, Object.values(eDriveCode)),
  }]),
));
for (const engine of Object.values(engineModels)) {
  if (!engine.name.trim() || !engine.description.trim() || ![engine.mass_t, engine.thrust_kN, engine.exhaustVelocity_kms].every(value => Number.isFinite(value) && value > 0)) {
    dataError('engines.json', engine.id, 'expected a name, description and positive engine ratings');
  }
  if (!Number.isFinite(engine.plumeResponse) || engine.plumeResponse < 0)
    dataError('engines.json', `${engine.id}.plumeResponse`, 'expected a finite non-negative band response');
  if (!Number.isFinite(engine.radiatorHeat_GW) || engine.radiatorHeat_GW < 0)
    dataError('engines.json', `${engine.id}.radiatorHeat_GW`, 'expected a finite non-negative heat');
}

export function engineModel(id: string, at: string): EngineModel {
  return Object.hasOwn(engineModels, id) ? engineModels[id] : dataError('ships.json', at, `unknown engine model "${id}"`);
}

export function hullLayoutId(value: string, at: string): HullLayoutId {
  return checkOneOf('ships.json', at, value, Object.keys(hullLayouts.layouts) as HullLayoutId[]);
}

interface SizedModel { name: string; description: string; mass_t?: number; crew?: number }
const sizedModels: Readonly<Record<SizedUnitRole, Readonly<Record<string, SizedModel>>>> = freezeData(unitModels);
for (const [role, models] of Object.entries(sizedModels)) {
  checkShape('unitModels.json', models, { name: '', description: '', mass_t: 0, crew: 0 }, ['mass_t', 'crew']);
  for (const [id, model] of Object.entries(models)) {
    if (!model.name.trim() || !model.description.trim()) dataError('unitModels.json', `${role}.${id}`, 'expected a model name and description');
    if ((['comms', 'computer', 'habitat'].includes(role) && model.mass_t === undefined)
      || (model.mass_t !== undefined && (!Number.isFinite(model.mass_t) || model.mass_t <= 0))) {
      dataError('unitModels.json', `${role}.${id}.mass_t`, 'expected a positive finite installed mass');
    }
    if ((role === 'habitat' && model.crew === undefined)
      || (model.crew !== undefined && (!Number.isSafeInteger(model.crew) || model.crew <= 0))) {
      dataError('unitModels.json', `${role}.${id}.crew`, 'expected a positive whole crew capacity');
    }
  }
}

export interface Installation {
  installationId: InstallationId;
  section: eSection;
  station: eStation;
  slot: number;
  /** Hull-sized and passive equipment is selected here; engines and mission sets are selected by the ship. */
  model?: string;
}
export type HullLayout = Readonly<Record<InstallationId, Readonly<Installation>>>;

interface RawMount { section: string; station: string; slot: number; model?: string }
type RawPlacements = Readonly<Record<string, Partial<RawMount>>>;

function sizedRole(id: InstallationId): id is SizedUnitRole { return Object.hasOwn(sizedModels, id); }
function sensorRole(id: InstallationId): id is eSensorUnitKey { return sensorRoles.some(role => role === id); }

export function sizedModel(role: SizedUnitRole, id: string): SizedModel {
  return Object.hasOwn(sizedModels[role], id) ? sizedModels[role][id]
    : dataError('hullLayouts.json', role, `unknown ${role} model "${id}"`);
}

/** Merge a hull's changes into the common mount list and validate its model choices and station slots. */
export function resolveHullLayout(name: string, defaults: RawPlacements, overrides: RawPlacements): HullLayout {
  const file = 'hullLayouts.json';
  for (const [role, placement] of [...Object.entries(defaults), ...Object.entries(overrides)]) {
    checkOneOf(file, name, role, installationIds);
    if (typeof placement !== 'object' || !placement || Array.isArray(placement)) dataError(file, `${name}.${role}`, 'expected an installation');
    for (const field of Object.keys(placement)) checkOneOf(file, `${name}.${role}`, field, ['section', 'station', 'slot', 'model']);
  }
  const occupied = new Set<string>();
  const fitted = {} as Record<InstallationId, Installation>;
  for (const installationId of installationIds) {
    const at = `${name}.${installationId}`;
    const node = { ...defaults[installationId], ...overrides[installationId] };
    const section = checkOneOf(file, `${at}.section`, node.section ?? '', HULL_SECTIONS);
    const station = checkOneOf(file, `${at}.station`, node.station ?? '', stations);
    const slot = node.slot;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1) dataError(file, at, 'expected a positive whole slot number');
    const location = `${section}.${slot}`;
    if (occupied.has(location)) dataError(file, at, `slot ${location} is occupied twice`);
    occupied.add(location);
    if (sizedRole(installationId)) {
      sizedModel(installationId, node.model ?? '');
    } else if (sensorRole(installationId)) {
      if (!node.model || SensorSuite.Models[node.model]?.role !== installationId) {
        dataError(file, at, `unknown ${installationId} model "${node.model ?? ''}"`);
      }
    } else if (node.model !== undefined) {
      dataError(file, at, 'this model is selected by the ship blueprint');
    }
    fitted[installationId] = { installationId, section, station, slot, model: node.model };
  }
  const sensorShare = sensorRoles.reduce((sum, role) => sum + SensorSuite.Models[fitted[role].model!].share, 0);
  if (Math.abs(sensorShare - 1) > 1e-9) dataError(file, name, 'the fitted passive sensors and CMS must share one sensor mass budget');
  return freezeData(fitted);
}

export const HULL_LAYOUTS: Readonly<Record<HullLayoutId, HullLayout>> = freezeData(
  Object.fromEntries(Object.entries(hullLayouts.layouts).map(([id, overrides]) => [
    id, resolveHullLayout(id, hullLayouts.installations, overrides),
  ])) as Record<HullLayoutId, HullLayout>,
);
