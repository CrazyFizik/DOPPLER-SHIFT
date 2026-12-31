import { SensorTuning } from '../sim/sensors/SensorTuning';
import type { ShipView } from '../sim/ship/view';

type WarningView = Pick<ShipView, 'rwr' | 'time' | 'inbound'>;

/** Display memory uses simulation time. It cannot prolong a sample, threat or bearing. */
export function radarHeard({ rwr, time }: WarningView): boolean {
  const at = rwr.lastRadarAt;
  return rwr.radarSignal || (at !== null && at <= time && time < at + SensorTuning.esm.signalHold_s);
}

/**
 * The three receiver lamps, a traffic light. LAUNCH covers both radars that can guide a round to us: the
 * ship that illuminates and the round's own seeker. Both mean the same danger.
 */
export function receiverLamps(view: WarningView): { readonly signal: boolean; readonly lock: boolean; readonly launch: boolean } {
  const { rwr } = view;
  return { signal: radarHeard(view), lock: rwr.lock, launch: rwr.launch || rwr.seeker };
}

/** A round comes at us, whichever set says so: its seeker, the ship that lights us for it, or our own radar. */
export function roundInbound({ rwr, inbound }: Pick<ShipView, 'rwr' | 'inbound'>): boolean {
  return rwr.seeker || rwr.launch || !!inbound;
}

/**
 * Both stations read the same receiver. A search emission alone cannot establish a lock. A command or anti-radiation
 * round gives no tone: only our radar sees it, and its warning stands above a LOCK and below a LAUNCH.
 */
export function warningText(view: WarningView): string {
  const { rwr } = view;
  if (rwr.seeker) return rwr.lock ? 'TORPEDO LOCK / RADAR LOCK' : 'TORPEDO LOCK';
  if (rwr.launch) return 'LAUNCH / ILLUMINATED';
  if (view.inbound) return 'TORPEDO INBOUND';
  if (rwr.lock) return 'RADAR LOCK';
  return radarHeard(view) ? 'RADAR EMISSION' : '';
}
