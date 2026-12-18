import type { LookLog } from '../Look';
import type { SenseContext } from './SenseContext';

/**
 * A sensor the CMS runs once a tick. `Observe` writes this tick's looks, detected
 * and missed, into the pass's log. A sensor writes only its own state and the log.
 */
export interface ISensor
{
    Observe(context: SenseContext, time: number, dt: number, log: LookLog): void;
}
