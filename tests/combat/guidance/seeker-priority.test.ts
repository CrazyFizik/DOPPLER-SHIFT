import { expect, test } from 'vitest';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { SeekerContact } from '../../../src/sim/weapons/torpedo/SeekerContact';
import { placedRound } from '../../fixtures/weapons';
import { lockAt } from '../../fixtures/fireControl';



test('an autonomous-first seeker frees illumination after acquisition; semi-active priority does not', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  const round = placedRound(encounter, locker.id, { x: 12_000, y: 0 }, 0,
    { trackNumber: number, seekerOn: true, mode: eGuidanceMode.Active, homing: target.id }).Snapshot();
  const preferredActive = { ...TORPEDOES.dual,
    seeker: { active: TORPEDOES.dual.seeker.active, semiActive: TORPEDOES.dual.seeker.semiActive } };
  expect(SeekerContact.RequiresIllumination(round)).toBe(true);
  expect(SeekerContact.RequiresIllumination(round, preferredActive)).toBe(false);
  const ghost = { ...round, homing: null, virtualHoming: 1_000_001, virtualSourceId: target.id };
  expect(SeekerContact.RequiresIllumination(ghost)).toBe(true);
  expect(SeekerContact.RequiresIllumination(ghost, preferredActive)).toBe(false);
  expect(SeekerContact.RequiresIllumination({ ...round, homing: null, mode: null }, preferredActive)).toBe(true);
});
