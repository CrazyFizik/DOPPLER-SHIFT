import type { CeresSector } from '../../game/ceres/CeresSector';
import type { SectorRun } from '../../game/sector';

/** COM works with a run that has the Ceres net: its orders, its registry and its desks. */
export type IComRun = SectorRun & { ceres: CeresSector };
