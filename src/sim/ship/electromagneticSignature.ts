import profiles from '../../../data/emSignatures.json';
import type { ShipBlueprint } from '../blueprints';
import { checkShape, dataError, freezeData } from '../data';
import { Emission, type IEmission } from '../sensors/signals/Emission';
import { eEmitterKind } from '../sensors/enums';
import { RadarEquation } from '../sensors/radar/RadarEquation';
import type { ITransmission } from '../sensors/signals/Signature';
import { HULL_LAYOUTS, type InstallationId } from './equipment';
import type { SpaceShip } from './spaceShip';
import type { SubSystem } from './subsystem';
import { CommsTerminal } from '../comms/CommsTerminal';
import { ChannelPlan } from '../sensors/ChannelPlan';

/** One unintentional tone a fitted model leaks, as effective radiated power in watts (RadarEquation.EsmPowerOfEirp). */
export interface EquipmentLine {
  band_GHz: number;
  /** Online electronics leakage, W EIRP, independent of deliberate transmitter state. */
  eirp_W: number;
  /** Additional leakage at full main thrust, W EIRP; zero for other installations. */
  thrustEirp_W: number;
}

const catalogue: Readonly<Record<string, Readonly<Record<string, readonly EquipmentLine[]>>>> = freezeData(profiles);
const candidates = Array.from({ length: ChannelPlan.Channels }, () => [] as { slot: string; model: string }[]);
for (const [slot, models] of Object.entries(catalogue)) {
  for (const [model, lines] of Object.entries(models)) {
    if (!Array.isArray(lines)) dataError('emSignatures.json', `${slot}.${model}`, 'expected a line array');
    for (const [index, line] of lines.entries()) {
      checkShape('emSignatures.json', { [`${slot}.${model}.${index}`]: line }, { band_GHz: 0, eirp_W: 0, thrustEirp_W: 0 });
      if (!(line.band_GHz > 0) || ![line.band_GHz, line.eirp_W, line.thrustEirp_W].every(Number.isFinite)
        || line.eirp_W < 0 || line.thrustEirp_W < 0 || (slot !== 'mainEngine' && line.thrustEirp_W !== 0)) {
        dataError('emSignatures.json', `${slot}.${model}`, 'expected a positive frequency and non-negative leakage powers');
      }
      if (!ChannelPlan.OnCentre(line.band_GHz)) dataError('emSignatures.json', `${slot}.${model}.${index}`, 'expected a line on an ESM channel centre (ChannelPlan)');
      if (line.eirp_W > 0 || line.thrustEirp_W > 0)
        candidates[ChannelPlan.ChannelOf(line.band_GHz)].push({ slot, model });
    }
  }
}

freezeData(candidates);

/** All equipment profiles compatible with this measured channel. No knowledge of the fitted ship. */
export function equipmentCandidates(carrier_GHz: number): readonly { readonly slot: string; readonly model: string }[] {
  if (!(carrier_GHz >= ChannelPlan.Low_GHz && carrier_GHz <= ChannelPlan.High_GHz)) return [];
  return candidates[ChannelPlan.ChannelOf(carrier_GHz)];
}

/** Every fitted model has an explicit profile, including empty profiles for passive structures. */
export function equipmentLines(slot: InstallationId, model: string): readonly EquipmentLine[] {
  return catalogue[slot]?.[model] ?? dataError('emSignatures.json', `${slot}.${model}`, 'missing equipment spectrum');
}

const fittedLines = new WeakMap<ShipBlueprint, readonly EquipmentLine[]>();
/** Every catalogue line a design's fitted models leak, its comms terminal's net leak aside. */
export function designLines(bp: ShipBlueprint): readonly EquipmentLine[] {
  const cached = fittedLines.get(bp);
  if (cached) return cached;
  const fitted = HULL_LAYOUTS[bp.layout];
  const selected: Partial<Record<InstallationId, string>> = {
    mainEngine: bp.thruster.engine.id, radar: bp.radar.id, fireControl: bp.radar.fireControl.id,
    ew: bp.ew.id, pds: bp.pds.id, cmee: bp.cmee.id,
  };
  const result = Object.values(fitted).flatMap((installation) =>
    equipmentLines(installation.installationId, selected[installation.installationId] ?? installation.model!));
  Object.freeze(result);
  fittedLines.set(bp, result);
  return result;
}

/** The model of a design's comms terminal. */
export function commsModelOf(bp: ShipBlueprint): string | undefined {
  return Object.values(HULL_LAYOUTS[bp.layout]).find((installation) => installation.installationId === 'comms')?.model;
}

const nominal = new WeakMap<ShipBlueprint, readonly Readonly<IEmission>[]>();
const nominalLines = new WeakMap<EquipmentLine, Readonly<IEmission>>();
/** One immutable catalogue model per installed tone, shared by every blueprint that fits it. */
function nominalEmission(line: EquipmentLine): Readonly<IEmission> {
  let model = nominalLines.get(line);
  if (!model) {
    model = Object.freeze({ band_GHz: line.band_GHz, prf_kHz: 0, pulse_us: 0, draw_MW: 0 });
    nominalLines.set(line, model);
  }
  return model;
}

/** Immutable nominal tones for classification; no hull identity or manufacturing fingerprint. */
export function equipmentEmissions(bp: ShipBlueprint): readonly Readonly<IEmission>[] {
  const cached = nominal.get(bp);
  if (cached) return cached;
  const result: readonly Readonly<IEmission>[] = Object.freeze(designLines(bp).map(nominalEmission));
  nominal.set(bp, result);
  return result;
}

type InstalledLine = { unit: SubSystem; line: EquipmentLine; params: ITransmission['params'] };
const installed = new WeakMap<SpaceShip, readonly InstalledLine[]>();

/**
 * Weak module leakage, inspired by the component spectrum in Objects in Space. Values are our
 * own game parameters, kept small against the load behind them: an idle radar, fire-control or EW
 * set leaks at most a thousandth of its hotel load, an idle drive a ten-thousandth of the plant's
 * rating. A healthy reference receiver hears an idle drive or the plant to about 700–1,400 km and
 * the electronics to about 40–300 km, so designs that share a drive part only at close range.
 * Switching a unit off or losing its power removes its lines. Passive receivers are not radars;
 * these tiny local-oscillator leaks supply no illumination to passive coherent location.
 */
export function equipmentTransmissions(ship: SpaceShip): ITransmission[] {
  if (ship.Destroyed) return [];
  let lines = installed.get(ship);
  if (!lines) {
    // The comms terminal's leak lies on the net it is tuned to, so it comes from the unit, not the catalogue.
    lines = ship.units.index.all.flatMap((unit) => [...equipmentLines(unit.spec.installationId, unit.spec.modelId),
      ...(unit instanceof CommsTerminal ? unit.LeakLines() : [])]
      .map((line, index) => ({ unit, line, params: Emission.Transmit({ band_GHz: line.band_GHz,
        prf_kHz: 0, pulse_us: 0, draw_MW: 0 }, Emission.Fingerprint(
        `${ship.identity.side}:${ship.identity.pennant}:${ship.identity.name}`, `${unit.spec.installationId}:${index}`)) })));
    installed.set(ship, lines);
  }
  const out: ITransmission[] = [];
  for (const { unit, line, params } of lines) {
    const effectiveness = unit.effectiveness();
    // Applied thrust already includes engine damage; do not apply that derating twice.
    const eirp = effectiveness * line.eirp_W + (effectiveness > 0 ? line.thrustEirp_W * ship.helm.thrust : 0);
    if (eirp > 0) out.push({ kind: eEmitterKind.Equipment, power: RadarEquation.EsmPowerOfEirp(eirp, line.band_GHz), params });
  }
  return out;
}
