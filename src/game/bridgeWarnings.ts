import type { ShipView } from '../sim/ship/view';

/** Both stations read the same receiver. A search emission alone cannot establish a lock. */
export function warningText({ rwr }: Pick<ShipView, 'rwr'>): string {
  if (rwr.seeker) return rwr.lock ? 'TORPEDO LOCK · RADAR LOCK' : 'TORPEDO LOCK';
  if (rwr.launch) return 'LAUNCH · ILLUMINATED';
  if (rwr.lock) return 'RADAR LOCK';
  return rwr.radarSignal ? 'RADAR EMISSION' : '';
}
