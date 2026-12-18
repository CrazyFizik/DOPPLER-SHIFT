import type { ContactRecord } from '../picture/ContactRecord';
import type { Environment, SpaceObject } from '../../environment';
import type { eStreamPurpose } from '../../enums';
import type { IffResponse } from '../picture/ICmsPicture';
import type { SpaceShip } from '../../ship/spaceShip';
import type { HullFile } from '../classifier';
import type { Signature } from '../signature';
import type { LockAim } from '../radar';

/**
 * What one ship's CMS reads in the sensing phase. The encounter builds it from the snapshot frozen
 * after flight, so the order in which the ships sense cannot change what any of them sees.
 */
export interface SenseContext
{
    /** The observing ship: the CMS writes only this ship's state. */
    readonly Ship: SpaceShip;
    /** The observer's own signature in the snapshot. */
    readonly Own: Signature;
    /** Every other object in the snapshot but the observer's own rounds. */
    readonly Others: readonly Signature[];
    readonly Environment: Environment;
    /** The environment's large bodies this tick: they shadow every look and link. */
    readonly Bodies: readonly SpaceObject[];
    /** The classifier's hull library for this sector. */
    readonly Library: readonly HullFile[];
    /** The ESM and IRST sample on their own intervals: this tick is one of theirs. */
    readonly SampleEsm: boolean;
    readonly SampleIr: boolean;
    /** ContactRecord numbers this ship's rounds in flight still ride. The CMS adds its own references. */
    readonly Reserved: Set<number>;
    /** Unit effectiveness, 0–1, as the ship's helpers give it. */
    readonly SearchEffectiveness: number;
    readonly FireControlEffectiveness: number;
    readonly CmsEffectiveness: number;
    readonly EsmEffectiveness: number;
    readonly IrstEffectiveness: number;
    readonly PclEffectiveness: number;
    /** ESM effectiveness times the fitted receiver's threshold gain. */
    readonly EsmScale: number;
    /** The ship's random stream for one purpose. */
    Random(purpose: eStreamPurpose): () => number;
    /** Where the LOCK dwell searches: the locked track's estimate and uncertainty, null with none. */
    AimLock(): LockAim | null;
    /** The fire-control set can hold this track now. */
    HoldsFireControl(track: number): boolean;
    /** Interrogate along a track: the reply, null for silence, undefined for a garble. */
    Interrogate(track: ContactRecord): IffResponse | null | undefined;
    /** Call this tick's changes in the contact picture on the bridge. */
    CallContacts(): void;
}
