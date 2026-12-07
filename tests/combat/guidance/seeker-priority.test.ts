import { expect, test } from 'vitest';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { requiresIllumination } from '../../../src/sim/weapons/torpedo';
import { placedRound } from '../../fixtures/weapons';
import { lockAt } from '../../fixtures/fireControl';



test('an autonomous-first seeker frees illumination after acquisition; semi-active priority does not', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  const round = placedRound(encounter, locker.id, { x: 12_000, y: 0 }, 0);
  Object.assign(round, { trackNumber: number, seekerOn: true, mode: eGuidanceMode.Active, homing: target.id });
  const preferredActive = { ...TORPEDOES.fast,
    seeker: { active: TORPEDOES.fast.seeker.active, semiActive: TORPEDOES.fast.seeker.semiActive } };
  expect(requiresIllumination(round)).toBe(true);
  expect(requiresIllumination(round, preferredActive)).toBe(false);
  round.homing = null;
  round.virtualHoming = 1_000_001;
  expect(requiresIllumination(round)).toBe(true);
  expect(requiresIllumination(round, preferredActive)).toBe(false);
  round.virtualHoming = null;
  round.homing = null;
  round.mode = null;
  expect(requiresIllumination(round, preferredActive)).toBe(true);
});
