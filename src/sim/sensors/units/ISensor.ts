import type { ObservationBuffer } from '../ObservationBuffer';
import type { ISenseContext } from './ISenseContext';

/**
 * A sensor the CMS runs once a tick. `Observe` writes this tick's looks, detected
 * and missed, into the pass's log. A sensor writes only its own state and the log.
 */
export interface ISensor
{
    Observe(context: ISenseContext, time: number, dt: number, log: ObservationBuffer): void;
}
