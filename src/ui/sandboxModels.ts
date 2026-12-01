import type { FlightModelId } from '../sim/flight/installed';

type MassLawId = 'constant' | 'variable';

interface DynamicsFamily {
  readonly name: string;
  readonly shortcut: string;
  readonly constant: FlightModelId;
  readonly variable: FlightModelId;
}

export const DYNAMICS_FAMILIES: readonly DynamicsFamily[] = [
  { name: 'VECTOR', shortcut: '1', constant: 'm1', variable: 'm2' },
  { name: 'RATE-LIMITED AXIAL', shortcut: '3', constant: 'm3', variable: 'm4' },
  { name: 'INERTIAL AXIAL', shortcut: '5', constant: 'm5', variable: 'm6' },
  { name: 'AXIAL + VERNIERS', shortcut: '7', constant: 'm7', variable: 'm8' },
];

export function familyOf(model: FlightModelId): DynamicsFamily {
  for (const family of DYNAMICS_FAMILIES) {
    if (family.constant === model || family.variable === model) return family;
  }
  throw new Error('Unknown sandbox model: ' + model);
}

export function massLawOf(model: FlightModelId): MassLawId {
  if (familyOf(model).constant === model) return 'constant';
  return 'variable';
}
