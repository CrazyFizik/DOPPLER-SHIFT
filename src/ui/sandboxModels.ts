import { eFlightModelId } from '../sim/flight/enums';

type MassLawId = 'constant' | 'variable';

interface DynamicsFamily {
  readonly name: string;
  readonly shortcut: string;
  readonly constant: eFlightModelId;
  readonly variable: eFlightModelId;
}

export const DYNAMICS_FAMILIES: readonly DynamicsFamily[] = [
  { name: 'VECTOR', shortcut: '1', constant: eFlightModelId.M1, variable: eFlightModelId.M2 },
  { name: 'RATE-LIMITED AXIAL', shortcut: '3', constant: eFlightModelId.M3, variable: eFlightModelId.M4 },
  { name: 'INERTIAL AXIAL', shortcut: '5', constant: eFlightModelId.M5, variable: eFlightModelId.M6 },
  { name: 'AXIAL + VERNIERS', shortcut: '7', constant: eFlightModelId.M7, variable: eFlightModelId.M8 },
];

export function familyOf(model: eFlightModelId): DynamicsFamily {
  for (const family of DYNAMICS_FAMILIES) {
    if (family.constant === model || family.variable === model) return family;
  }
  throw new Error('Unknown sandbox model: ' + model);
}

export function massLawOf(model: eFlightModelId): MassLawId {
  if (familyOf(model).constant === model) return 'constant';
  return 'variable';
}
