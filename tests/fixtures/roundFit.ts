import { vi } from 'vitest';
import { eTubeSize } from '../../src/sim/ship/enums';
import { TorpedoCatalogue } from '../../src/sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoBlueprint, TorpedoType } from '../../src/sim/weapons/catalog/TorpedoBlueprint';

/** Substitute one S1 design for the duration of a trial. Leave all installed models immutable. */
export function fitTestRound(family: TorpedoType, build: (fit: TorpedoBlueprint) => TorpedoBlueprint) {
  const get = TorpedoCatalogue.Get;
  const trial = vi.spyOn(TorpedoCatalogue, 'Get').mockImplementation((type, size) => {
    const fit = get(type, size);
    return type === family && size === eTubeSize.Standard ? build(fit) : fit;
  });
  return () => trial.mockRestore();
}
