import { CmsTuning } from './CmsTuning';
import type { SpaceObject } from '../../environment';
import { DefencePicture, type IDefenceContact } from '../picture/DefencePicture';
import { SearchRadar } from './SearchRadar';
import { RadarControls } from './RadarControls';
import { TacticalPicture } from '../picture/TacticalPicture';
import { EsmReceiver } from './EsmReceiver';
import { FireControlRadar } from './FireControlRadar';
import { Irst } from './Irst';
import { PclReceiver } from './PclReceiver';
import { DAMAGE_TUNING } from '../../ship/damageTuning';
import { eUnitStatus } from '../../ship/enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import type { Vec2 } from '../../vec';
import { ContactQueries } from '../picture/ContactQueries';
import type { ContactRecord } from '../picture/ContactRecord';
import { eEmitterKind, eAssessment, eObservationChannel, eTrackSource, eTrackStatus } from '../enums';
import { SensorSuite, type ISensorUnitSpec } from '../catalog/SensorSuite';
import type { IObservation } from '../Observation';
import { IdentityCatalogue } from '../identity/IdentityCatalogue';
import { ObservationBuffer } from '../ObservationBuffer';
import { ContactPicture } from '../contact/ContactPicture';
import type { IContactPicture, ISourceState } from '../picture/IContactPicture';
import { eStreamPurpose } from '../../enums';
import { SensorTuning } from '../SensorTuning';
import type { ISenseContext } from './ISenseContext';
import { Signature, type ISignature } from '../signals/Signature';

export interface IReceiverFit
{
    readonly Esm: EsmReceiver['spec'];
    readonly Irst: Irst['spec'];
    readonly Pcl: PclReceiver['spec'];
    readonly Search: SearchRadar['spec'];
    readonly FireControl: FireControlRadar['spec'];
}

/** A transfer can move assignments, never credentials or a mutable contact. */
export interface IEchoTransfer
{
    readonly From: { readonly number: number; readonly reference: number };
    readonly To: { readonly number: number; readonly reference: number };
}

/**
 * The combat management system: it runs the ship's sensors, integrates their
 * looks into the contact picture, classifies, interrogates and hands a contact to fire control.
 * Without it no return becomes a contact.
 */
export class Cms extends SubSystem<UnitSpec & { set: ISensorUnitSpec }>
{
    private readonly _esm: EsmReceiver;
    private readonly _irst: Irst;
    private readonly _pcl: PclReceiver;
    private readonly _search: SearchRadar;
    private readonly _fireControl: FireControlRadar;
    private readonly _controls: RadarControls;

    public constructor(spec: Readonly<UnitSpec & { set: ISensorUnitSpec }>, fit: IReceiverFit | Cms)
    {
        super(spec);
        this._esm = fit instanceof Cms ? fit.Esm.copy() : new EsmReceiver(fit.Esm);
        this._irst = fit instanceof Cms ? fit.Irst.copy() : new Irst(fit.Irst);
        this._pcl = fit instanceof Cms ? fit.Pcl.copy() : new PclReceiver(fit.Pcl);
        this._search = fit instanceof Cms ? fit.Search.copy() : new SearchRadar(fit.Search);
        this._fireControl = fit instanceof Cms ? fit.FireControl.copy() : new FireControlRadar(fit.FireControl);
        this._controls = new RadarControls({ radar: this._search, fireControl: this._fireControl });
        this._picture = new ContactPicture(() => this._stream!(), this.spec.set.contactCapacity ?? SensorSuite.Models.cms.contactCapacity!);
    }

    public get Esm(): EsmReceiver { return this._esm; }
    public get Irst(): Irst { return this._irst; }
    public get Pcl(): PclReceiver { return this._pcl; }
    public get Search(): SearchRadar { return this._search; }
    public get FireControl(): FireControlRadar { return this._fireControl; }
    public get Controls(): RadarControls { return this._controls; }

    // Tracking and control stay at full rate. Only new identification evidence is slower.
    protected override get damagedOutput(): number { return 1; }

    public get IdentificationRate(): number
    {
        if (!this.effectiveness()) return 0;
        return this.status === eUnitStatus.Damaged ? DAMAGE_TUNING.identificationRate : 1;
    }

    /** The picture's random stream: bound at the first pass, when the encounter's streams are known. */
    private _stream: (() => number) | null = null;
    private _identificationSeed: number | null = null;
    private _picture: ContactPicture;
    private _observedAt = -Infinity;
    private _blindThrough = -Infinity;
    private _defence: readonly IDefenceContact[] = DefencePicture.Empty;

    public get Defence(): readonly IDefenceContact[] { return this._defence; }

    /** Whether search was on during the last identity review. */
    private _receiving = new Set<eObservationChannel>();
    /** When the identity steps last ran, s: once a second, or with any look. */
    private _lastAged = -Infinity;

    /** This pass's recorded observations in capture order. */
    private readonly _capture = new ObservationBuffer();
    private _looks: readonly IObservation[] = [];

    public get Looks(): readonly IObservation[]
    {
        return this._looks;
    }

    /** A reassigned display number cannot inherit the previous designation. */
    public get DesignatedTrack(): number | null
    {
        const number = this._fireControl.LockedTrack;
        const reference = this._fireControl.Designated;
        if (number === null || reference === null) return null;
        const displayed = ContactQueries.DisplayedReference(reference, this._picture.BearingOwners);
        return this._picture.RecordByNumber(number)?.reference === displayed ? number : null;
    }

    /** A confirmed FCR dwell sequence supports at most one visible contact. */
    public Publish(owner: number, time: number, operational: boolean, canHold: (number: number) => boolean): TacticalPicture
    {
        const available = operational && this.effectiveness() > 0;
        const control = this._fireControl;
        const lock = available && control.Armed && control.effectiveness() > 0 && control.spec.range_km > 0
            ? this.DesignatedTrack : null;
        return new TacticalPicture(this._picture, {
            owner, time, available, lock, CanHold: canHold, defence: available ? this._defence : DefencePicture.Empty,
            supported: lock !== null && control.HasSolution,
            echo: lock !== null ? control.EchoTrack : null,
            launchReferences: this._esm.Rwr.launchReferences,
            searchOn: available && this._controls.on && this._search.effectiveness() > 0,
        });
    }

    /** The ship's contact picture. */
    public get Picture(): IContactPicture
    {
        return this._picture;
    }

    /**
     * One sensing pass: each sensor's `Observe`, then the picture, the LOCK check, IFF,
     * classification and the bridge calls.
     */
    public Update(context: ISenseContext, time: number, dt: number): IEchoTransfer | null
    {
        this._observedAt = time;
        if (context.CmsEffectiveness <= 0)
        {
            this.StopReception();
            if (this._search.On && context.SearchEffectiveness > 0) SearchRadar.Advance(this._controls, dt);
            return null;
        }
        const lock = this._fireControl.LockedTrack;
        const before = lock === null ? undefined : this._picture.RecordByNumber(lock);
        const from = before && { number: before.number, reference: before.reference };
        this.Observe(context, time, dt);
        this._defence = DefencePicture.Capture(this._picture, context.Side, time, this._blindThrough);
        const continued = this._fireControl.LockedTrack;
        if (!from || continued === null) return null;
        const after = this._picture.RecordByNumber(continued);
        if (!after || (after.number === from.number && after.reference === from.reference)) return null;
        return { From: from, To: { number: after.number, reference: after.reference } };
    }

    /** A switch or casualty ends service. A quiet interval between visits does not. */
    private Receive(channel: eObservationChannel, enabled: boolean): boolean
    {
        if (this._receiving.has(channel) === enabled) return false;
        if (enabled) this._receiving.add(channel);
        else
        {
            this._receiving.delete(channel);
            this._picture.Release(channel);
        }
        return true;
    }

    private Observe(context: ISenseContext, time: number, dt: number): void
    {
        this._stream ??= context.Random(eStreamPurpose.Tracker);
        this._identificationSeed ??= Math.floor(context.Random(eStreamPurpose.Identification)() * 2 ** 32);
        const radar = this._controls;
        const picture = this._picture;
        const log = this._capture;
        log.Begin(time, picture.Miss);
        // Search and heat share the cloud.
        const cloud = context.Environment.activity?.Cloud;
        const sky = cloud ? { ...context, Others: [...context.Others, cloud] } : context;
        const own = sky.Own;
        const enabled = radar.on && context.SearchEffectiveness > 0;
        const radarSwitched = this.Receive(eObservationChannel.Search, enabled);
        this.Receive(eObservationChannel.FireControl, this._fireControl.Armed && context.FireControlEffectiveness > 0);
        this.Receive(eObservationChannel.Passive, context.PclEffectiveness > 0);
        this.Receive(eObservationChannel.Infrared, context.IrstEffectiveness > 0);
        this.Receive(eObservationChannel.Esm, context.EsmEffectiveness > 0);
        this._search.Observe(sky, time, dt, log);
        this._fireControl.Observe(context, time, dt, log);
        this._pcl.Observe(context, time, dt, log);
        this._esm.Observe(context, time, dt, log);
        this._irst.Observe(sky, time, dt, log);
        this._search.ResolveImages(sky, log);
        this._looks = log.Looks;
        picture.SetReservations(context.Reserved);
        // Empty passes still age the picture. Only build the source index if the picture reads it.
        let sources: Map<number, ISignature> | undefined;
        // A source no ship or object is: an image the radar or the ESM keyed.
        const receiverImage = (source: number): ISourceState | undefined =>
            this._search.Ghosts.State(source, time) ?? this._esm.Ghosts.State(source, time);
        // The radio keeps its log independently. Do not replay old fleet positions as a new fix after repair.
        const reports = this._blindThrough === -Infinity || !context.Reports.length ? context.Reports
            : context.Reports.filter(item => item.Report.Time > this._blindThrough);
        const control = this._fireControl;
        if (radar.lock !== null) control.Designated ??= picture.RecordByNumber(radar.lock)?.reference ?? null;
        const catalogue = (): Map<number, ISignature> =>
        {
            if (sources === undefined)
            {
                sources = new Map();
                for (const other of sky.Others) sources.set(other.id, other);
                // Beyond the radio field a source is only warm: no repeater image reaches us from there.
                for (const distant of sky.DistantHeat) sources.set(distant.id, distant);
            }
            // Repeater images have motion but no physical signature, reply or identity file.
            return sources;
        };
        const state = (source: number): ISourceState | undefined => catalogue().get(source) ?? receiverImage(source);
        for (const look of log.Looks)
        {
            if (!look.Plot || look.Source === null) continue;
            IdentityCatalogue.Shared.Capture(look, catalogue().get(look.Source));
            // A repeater supplies the motion of the false image.
            if (look.Centre) continue;
            const sample = state(look.Source);
            if (!sample) continue;
            const { pos, vel } = sample;
            const direct = look.Radial !== null && !look.Absorbed && !look.Plot?.ghost;
            look.Centre = { Bearing: Math.atan2(pos.y - own.pos.y, pos.x - own.pos.x), Motion: { pos: { ...pos }, vel: { ...vel } },
                Radial: direct ? Signature.RadialVelocity(own, sample) : undefined };
        }
        const continuation = picture.Integrate(log.Looks, time, own, state, reports, control.EchoTrack);
        this.PointBeam(context, continuation);
        // Classification and BDA run once a second or with any look; IFF with them, or when the
        // radar was switched: only then can a status, a look or the ability to interrogate change.
        const aged = log.Looks.length > 0 || context.SampleIr || context.SampleEsm || time - this._lastAged >= 1;
        if (aged) this._lastAged = time;
        if (!aged && !radarSwitched)
        {
            return;
        }
        const review = { side: context.Side, library: context.Library, time, creditRate: this.IdentificationRate,
            seed: this._identificationSeed, receiver: radar.spec };
        for (const contact of picture.Preliminary) contact.Preview(review);
        for (const contact of picture.Tracks)
        {
            if (contact.Number === 0) continue;
            const track = contact.Record;
            // Publish affiliation and the reply from the same pass, even on a switch-only tick.
            const previous = track.iff;
            // A delayed fleet position can refresh the fix without renewing an earlier reply.
            if (!enabled || track.status !== eTrackStatus.Confirmed || track.nContacts > 1) track.iff = undefined;
            else if (track.lastUpdate === time) contact.AcceptReply(context.Interrogate(track), time);
            else
            {
                const resultAt = previous ? track.replyAt ?? -Infinity : track.lastUpdate;
                if (time - resultAt > CmsTuning.SourceRecent_s[eTrackSource.Radar]) track.iff = undefined;
            }
            if (aged || previous !== track.iff)
            {
                // A precise return cannot tell the captain that a continuous lock has changed subject.
                // Instrumental evidence must first distinguish the designated track from the echo.
                const disputed = control.LockedTrack !== control.EchoTrack
                    && (track.number === control.LockedTrack || track.number === control.EchoTrack);
                contact.Identify(review, disputed ? undefined : context.Registration);
                // A struck contact with no further emissions is MIA until it burns or transmits again
                // (waste heat alone is not evidence of continued activity).
                if (track.hitAt !== undefined)
                {
                    const sign = Math.max(track.hitAt, track.sourceSeen[eTrackSource.Esm] ?? -Infinity, track.plumeAt ?? -Infinity);
                    if (track.assessment === eAssessment.Hit && time - sign >= SensorTuning.radar.mia_s)
                    {
                        track.assessment = eAssessment.Mia;
                        track.miaAt = time;
                    }
                    else if (track.assessment === eAssessment.Mia && sign > (track.miaAt ?? Infinity))
                    {
                        track.assessment = eAssessment.Hit;
                    }
                }
            }
        }
        if (aged)
        {
            context.CallContacts();
        }
    }

    /**
     * The lock stays with the contact the captain chose, under the number that shows it. The beam goes
     * with the strongest echo in its gate, which may be another contact: a decoy, a repeater, a ship
     * alongside. The bridge learns of it only when it knows that echo for something else, and then the
     * beam comes back. It also comes back when the echo is gone.
     */
    private PointBeam(context: ISenseContext, echo: number | null): void
    {
        const control = this._fireControl;
        if (control.LockedTrack === null) return;
        const picture = this._picture;
        // While another contact hides the chosen one, the lock is shown on that one.
        const reference = control.Designated === null ? null : ContactQueries.DisplayedReference(control.Designated, picture.BearingOwners);
        const target = picture.Records.find(record => record.reference === reference);
        if (target === undefined || !context.HoldsFireControl(target.number))
        {
            control.Lock(null);
            return;
        }
        if (target.number !== control.LockedTrack) control.Follow(target.number);
        if (echo !== null && echo !== target.number)
        {
            const other = context.HoldsFireControl(echo) ? picture.RecordByNumber(echo) : undefined;
            if (other === undefined || Cms.Differs(other, target)) echo = null;
        }
        control.Ride(echo);
    }

    /** Whether what is known for certain of two contacts says they are not the same thing. */
    private static Differs(a: ContactRecord, b: ContactRecord): boolean
    {
        return !!a.inert !== !!b.inert
            || !!a.classSure && !!b.classSure && a.classGuess !== b.classGuess
            || !!a.sideSure && !!b.sideSure && a.idSide !== b.idSide;
    }

    public override SetSwitchedOff(off: boolean): void
    {
        super.SetSwitchedOff(off);
        if (this.switchedOff) this.StopReception();
    }

    /** Called also when a casualty arrives between sensing and defence. No new measurement survives that boundary. */
    public StopReception(): void
    {
        this._blindThrough = this._observedAt;
        this._defence = DefencePicture.Empty;
        this._search.Forget();
        this._fireControl.LoseTracking();
        this._pcl.Forget();
        this._esm.Forget();
        this._picture.Suspend(this._observedAt);
        this._lastAged = -Infinity;
        this._receiving.clear();
        this._looks = [];
    }

    /** A witness can put a flash on its own plot only with an independent ranged observation. */
    public LocateFlash(own: Vec2, position: Vec2, time: number, bodies: readonly SpaceObject[]): Readonly<Vec2> | null
    {
        if (this.effectiveness() <= 0 || !this.Defence.length) return null;
        const bearing = this._irst.FlashBearing(own, position, bodies);
        if (bearing === null) return null;
        return DefencePicture.Locate(this.Defence, own, bearing, Irst.BearingSigma_rad(Infinity), time);
    }

    /** A local assessment is evidence about an observed contact, independent of the launch report. */
    public AssessImpact(track: number, reference: number | undefined, position: Vec2, time: number, radius: number): void
    {
        if (this.effectiveness() <= 0) return;
        const row = this._picture.RecordByNumber(track);
        if (!row || row.reference !== reference || row.assessment || row.inert || row.status === eTrackStatus.Lost) return;
        const estimate = ContactQueries.Position(row, time);
        if (estimate && Math.hypot(estimate.x - position.x, estimate.y - position.y) <= radius + 3 * row.uncertainty)
        {
            row.assessment = eAssessment.Hit;
            row.hitAt = time;
        }
    }

    public AssessBlast(own: Vec2, position: Vec2, time: number, bearing: number, error: number, source: number): number | undefined
    {
        if (this.effectiveness() <= 0) return undefined;
        return this._picture.AssessBlast(own, position, time, bearing, error, source);
    }

    /** The receiver reports only new edges. Correlation uses our local picture after sensing. */
    public ReceiveWarnings(own: Vec2, time: number, listening: boolean, locks: number[], launches: number[],
        seekers: number[]): { Lock?: number; Launch?: number; Seeker?: number }
    {
        if (!listening || this.effectiveness() <= 0)
        {
            this._esm.Forget();
            return {};
        }
        const rwr = this._esm.Rwr;
        const changes = {
            Lock: rwr.lock ? undefined : locks[0],
            Launch: rwr.launch ? undefined : launches[0],
            Seeker: rwr.seeker ? undefined : seekers[0],
        };
        rwr.lock = locks.length > 0;
        rwr.launch = launches.length > 0;
        rwr.seeker = seekers.length > 0;
        rwr.lockBearings = locks;
        rwr.launchBearings = launches;
        rwr.seekerBearings = seekers;
        this.CorrelateBeams(own, time);
        return changes;
    }

    /** Two beams on one possible emitter are ambiguous even across STT and ICW. */
    private CorrelateBeams(own: Vec2, time: number): void
    {
        const rwr = this._esm.Rwr;
        if (!rwr.lock && !rwr.launch)
        {
            rwr.lockReferences = [];
            rwr.launchReferences = [];
            return;
        }
        const err = SensorTuning.classifier.hostileActBearing_rad / Math.sqrt(SensorTuning.esm.bearingGate);
        const matches = [...rwr.lockBearings, ...rwr.launchBearings].map(bearing =>
        {
            const candidates = this._picture.OnBearing(own, bearing, err, time,
                track => track.emitters?.some(estimate => estimate.kind === eEmitterKind.FireControl
                    && time - estimate.heard <= 2 * SensorTuning.esm.update_s) ?? false);
            return candidates.length === 1 ? candidates[0].reference : undefined;
        });
        const unique = (ref: number | undefined): ref is number =>
            ref !== undefined && matches.indexOf(ref) === matches.lastIndexOf(ref);
        rwr.lockReferences = matches.slice(0, rwr.lockBearings.length).filter(unique);
        rwr.launchReferences = matches.slice(rwr.lockBearings.length).filter(unique);
    }

    public override copy(): Cms
    {
        return this.copyStateTo(new Cms(this.spec, this));
    }

    /** A continuation also retains contact history, dwell, held images and the exact stream positions. */
    public Clone(random: (purpose: eStreamPurpose) => () => number): Cms
    {
        const copy = this.copy();
        copy._search.CopyFrom(this._search);
        copy._fireControl.CopyFrom(this._fireControl);
        copy._esm.CopyFrom(this._esm);
        if (this._stream) copy._stream = random(eStreamPurpose.Tracker);
        copy._picture = this._picture.Clone(() => copy._stream!());
        copy._identificationSeed = this._identificationSeed;
        copy._receiving = new Set(this._receiving);
        copy._lastAged = this._lastAged;
        copy._defence = this._defence;
        copy._observedAt = this._observedAt;
        copy._blindThrough = this._blindThrough;
        copy._looks = structuredClone(this._looks);
        return copy;
    }
}
