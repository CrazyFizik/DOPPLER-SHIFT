import type { ContactRecord } from '../picture/ContactRecord';
import type { Environment, SpaceObject } from '../../environment';
import type { eStreamPurpose } from '../../enums';
import type { IIffResponse } from '../picture/ICmsPicture';
import type { eSide } from '../../ship/enums';
import type { INetReport } from '../picture/IContactPicture';
import type { IRadarState, ILockAim } from './RadarControls';
import type { Registration } from '../identity/ContactDisclosure';
import type { IHullFile } from '../identity/ContactIdentity';
import type { ISignature } from '../signals/Signature';

/**
 * What one ship's CMS reads in the sensing phase. The encounter builds it from the snapshot frozen
 * after flight, so the order in which the ships sense cannot change what any of them sees.
 */
export interface ISenseContext
{
    readonly Side: eSide;
    readonly Radar: IRadarState;
    readonly Contacts: readonly ContactRecord[];
    readonly Reports: readonly INetReport[];
    /** The observer's own signature in the snapshot. */
    readonly Own: ISignature;
    /** Every other object within the shared contact field but the observer's own rounds. */
    readonly Others: readonly ISignature[];
    /** Warm sources beyond that field. Only the IRST reads them. */
    readonly DistantHeat: readonly ISignature[];
    readonly Environment: Environment;
    /** The environment's large bodies this tick: they shadow every look and link. */
    readonly Bodies: readonly SpaceObject[];
    /** The classifier's hull library for this sector. */
    readonly Library: readonly IHullFile[];
    /** Private lookup for the final identification tier, independent of the intelligence library. */
    readonly Registration?: Registration;
    /** The ESM and IRST sample on their own intervals: this tick is one of theirs. */
    readonly SampleEsm: boolean;
    readonly SampleIr: boolean;
    /** Numbers held by the lock, pending orders or live weapons. */
    readonly Reserved: ReadonlySet<number>;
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
    AimLock(track?: number): ILockAim | null;
    /** The fire-control set can hold this track now. */
    HoldsFireControl(track: number): boolean;
    /** Interrogate along a track: the reply, null for silence, undefined for a garble. */
    Interrogate(track: ContactRecord): IIffResponse | null | undefined;
    /** Call this tick's changes in the contact picture on the bridge. */
    CallContacts(): void;
}
