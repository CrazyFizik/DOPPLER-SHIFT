import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import { WEAPON_TUNING } from '../tuning';

/** Equivalent full-density area in the encounter plane, including the inverse-square tail. */
export function fragmentArea_km2(core_km: number, limit_km: number): number {
  return Math.PI * core_km * core_km * (1 + 2 * Math.log(limit_km / core_km));
}

/** Relative kinetic energy includes the mean square speed of the dispersed fragments.
 * The common speed is a catalogue comparison point. The encounter always passes the actual relative speed. */
export function fragmentDamage(spec: Pick<TorpedoBlueprint, 'warhead' | 'fuse'>, d: number,
  relativeSpeed: number = WEAPON_TUNING.assembly.referenceSpeed_kms): number {
  const { proximity_km } = spec.fuse;
  const { damage, fragmentRadius_km } = spec.warhead;
  if (d > fragmentRadius_km) return 0;
  const { referenceSpeed_kms, dispersionSpeed_kms } = WEAPON_TUNING.assembly;
  const energy = (relativeSpeed ** 2 + dispersionSpeed_kms ** 2) / (referenceSpeed_kms ** 2 + dispersionSpeed_kms ** 2);
  return damage * energy * (proximity_km / Math.max(d, proximity_km)) ** 2;
}
