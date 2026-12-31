import type { SubSystem } from '../../src/sim/ship/subsystem';

/** A unit struck and already repaired by the crew: it runs DAMAGED until a yard restores it. */
export function wear(unit: SubSystem): void
{
    unit.ApplyFault(1);
    unit.AdvanceRepair(1);
}
