import type { eTrackStatus } from '../../enums';

/**
 * Whether one sighting exists, as one existence option decides it. A look arrives at its channel's
 * revisit; nothing happens between looks, so the result does not depend on the simulation step.
 */
export interface IExistence
{
    /** Tentative until confirmed; Lost once dropped. A lost sighting takes no more looks. */
    readonly Status: eTrackStatus;
    /** The score the bridge's confidence and the group rules read, in Wald's units. */
    readonly Score: number;
    /**
     * One look. `pd` is the truth's detection chance at the look's mean SNR, `pfa` the cell's
     * false-alarm chance, `detected` the receiver's outcome shared by all options, `signal`
     * a detection's expected amplitude term at that SNR (`ExistenceLaw.SignalGain`; 0 without one).
     */
    Look(pd: number, pfa: number, detected: boolean, signal?: number): void;
}
