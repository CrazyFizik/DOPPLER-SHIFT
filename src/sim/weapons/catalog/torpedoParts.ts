import motors from '../../../../data/torpedoMotors.json';
import families from '../../../../data/torpedoes.json';
import parts from '../../../../data/torpedoParts.json';
import { checkOneOf, checkShape, dataError, freezeData } from '../../data';
import { Emission } from '../../sensors/signals/Emission';
import { eGuidanceLaw, eGuidanceMode } from '../enums';
import type { RoundParts } from './TorpedoAssembly';
import type { SeekerComponents, TorpedoType } from './TorpedoBlueprint';
import { WEAPON_TUNING } from '../tuning';

/** A family carries a complete fit. A size variant replaces only the selected equipment. */
export interface RoundPlan {
  readonly code: string;
  readonly name: string;
  readonly motor: string;
  readonly tank: string;
  readonly seeker: string;
  /** Installed channels in priority order. Sizes share the family fit. */
  readonly channels: readonly string[];
  readonly link: string;
  readonly computer: string;
  /** Fraction of initial Δv used as the closing-speed reference for this fit. */
  readonly approachFraction?: number;
  readonly warhead: string;
  readonly fuse: string;
  readonly rcs: number;
  readonly ir: number;
}
const file = 'torpedoParts.json';
const channels = [eGuidanceMode.SemiActive, eGuidanceMode.Active, eGuidanceMode.AntiRadiation, eGuidanceMode.Infrared] as const;

const receiver = { aperture_m2: 0, noiseTemperature_K: 0, losses_dB: 0 };
/** The shape each guidance receiver must have in the data. */
const COMPONENT_SHAPES: Record<typeof channels[number], object> = {
  [eGuidanceMode.SemiActive]: { ...receiver },
  [eGuidanceMode.Active]: { peakPower_kW: 0, ...receiver, dwell_s: 0, channel: 0, emission: { band_GHz: 0, prf_kHz: 0, pulse_us: 0, draw_MW: 0 } },
  [eGuidanceMode.AntiRadiation]: { sensitivity_dBm: 0 },
  [eGuidanceMode.Infrared]: { range_km: 0 },
};

checkShape('torpedoes.json', families, {
  code: '', name: '', motor: '', tank: '', seeker: '', channels: [], link: '', computer: '',
  warhead: '', fuse: '', rcs: 0, ir: 0,
}, ['approachFraction']);
checkShape('torpedoMotors.json', motors, { mass_kg: 0, exhaust_kms: 0, thrustToWeight: 0 });
const groups = ['tanks', 'seekers', 'receiverSets', 'links', 'computers', 'fuses', 'warheads'] as const;
for (const name of Object.keys(parts)) checkOneOf(file, 'parts', name, groups);
for (const name of groups) {
  if (!parts[name] || typeof parts[name] !== 'object' || Array.isArray(parts[name])) dataError(file, name, 'expected a catalogue');
}
checkShape(file, parts.tanks, { propellant_kg: 0, shellFraction: 0 });
checkShape(file, parts.fuses, { proximity_km: 0, closestApproach_km: 0 });
checkShape(file, parts.warheads, { fragmentRadius_km: 0 });
checkShape(file, parts.links, { mass_kg: 0, mode: '' });
checkShape(file, parts.computers, { mass_kg: 0, battery_kg: 0, law: '' }, ['navigationConstant']);
checkShape(file, parts.seekers, {
  mass_kg: 0, receiverSet: '', geometry: { fov_deg: 0, gimbalLimit_deg: 0, trackingRate_deg_s: 0 },
});
for (const [id, sensor] of Object.entries(parts.seekers)) {
  part(file, id + '.receiverSet', sensor.receiverSet, parts.receiverSets);
}
for (const [id, set] of Object.entries(parts.receiverSets)) {
  const receivers: SeekerComponents = set;
  if (!receivers || !Object.keys(receivers).length) dataError(file, id, 'expected fitted receivers');
  for (const [key, spec] of Object.entries(receivers)) {
    const mode = checkOneOf(file, id, key, channels);
    checkShape(file, { [`${id}.${key}`]: spec }, COMPONENT_SHAPES[mode]);
    for (const [field, value] of Object.entries(spec)) {
      if (typeof value !== 'number') continue;
      if (!Number.isFinite(value)) dataError(file, `${id}.${key}.${field}`, 'must be finite');
      if (field !== 'sensitivity_dBm' && field !== 'channel' && value <= 0)
        dataError(file, `${id}.${key}.${field}`, 'expected positive value');
    }
  }
  if (receivers.active) Emission.Check(file, `${id}.active.emission`, receivers.active.emission);
}

for (const [family, plan] of Object.entries(families)) {
  if (!!plan.link !== (family === 'cmd') || !!plan.seeker === !!plan.link)
    dataError('torpedoes.json', family, 'only CMD carries a command receiver in place of a seeker');
}

export const ROUND_PLANS: Readonly<Record<TorpedoType, RoundPlan>> = freezeData(families);
freezeData(motors);
freezeData(parts);

function part<T extends object>(source: string, id: string, key: string, inventory: T): T[keyof T] {
  if (!Object.hasOwn(inventory, key)) dataError(source, id, `no part named "${key}"`);
  return inventory[key as keyof T];
}

/** Empty seeker and link slots carry neither mass nor sensing privileges. */
export function resolveParts(source: string, id: string, plan: RoundPlan, limit: RoundParts['limit']): RoundParts {
  const { approachFraction = WEAPON_TUNING.assembly.defaultApproachFraction } = plan;
  if (!Number.isFinite(approachFraction) || approachFraction <= 0 || approachFraction > 1)
    dataError(source, id + '.approachFraction', 'expected a fraction in (0, 1]');
  const link = plan.link ? part(source, id + '.link', plan.link, parts.links) : null;
  const computer = part(source, id + '.computer', plan.computer, parts.computers);
  const head = plan.seeker ? part(source, id + '.seeker', plan.seeker, parts.seekers) : null;
  const available: SeekerComponents = head ? part(file, head.receiverSet, head.receiverSet, parts.receiverSets) : {};
  const slots = plan.channels;
  if (!!head !== (slots.length > 0) || new Set(slots).size !== slots.length)
    dataError(source, id + '.channels', 'expected distinct channels for the fitted head');
  const receivers = Object.fromEntries(slots.map(key => {
    const mode = checkOneOf(source, id + '.channels', key, channels);
    if (!available[mode]) dataError(source, id + '.channels', 'unsupported channel ' + key);
    return [mode, available[mode]];
  }));
  return {
    limit,
    motor: part(source, id + '.motor', plan.motor, motors),
    tank: part(source, id + '.tank', plan.tank, parts.tanks),
    seeker: head && { mass_kg: head.mass_kg, geometry: head.geometry, receivers },
    link: link && { ...link, mode: checkOneOf(file, plan.link + '.mode', link.mode, [eGuidanceMode.Command] as const) },
    computer: { ...computer, law: checkOneOf(file, plan.computer + '.law', computer.law, Object.values(eGuidanceLaw)) },
    approachFraction,
    warhead: part(source, id + '.warhead', plan.warhead, parts.warheads),
    fuse: part(source, id + '.fuse', plan.fuse, parts.fuses),
  };
}
