import { DAMAGE_TUNING } from '../../ship/damageTuning';
import { eUnitStatus } from '../../ship/enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { eAssessment, eTrackSource, eTrackStatus } from '../enums';
import type { SensorUnitSpec } from '../sensorSuite';
import { LookLog, type Look } from '../Look';
import { ContactCore } from '../picture/ContactCore';
import type { IContactPicture, NetReport, SourceState } from '../picture/IContactPicture';
import type { ICmsPicture } from '../picture/ICmsPicture';
import { eStreamPurpose } from '../../enums';
import { SENSOR_TUNING } from '../tuning';
import type { SenseContext } from './SenseContext';
import type { Signature } from '../signature';
import { drfmAim } from '../radarEcho';

/**
 * The combat management system: it runs the ship's sensors, integrates their
 * looks into the contact picture, classifies, interrogates and hands a contact to fire control.
 * Without it no return becomes a contact.
 */
export class Cms extends SubSystem<UnitSpec & { set: SensorUnitSpec }>
{
    // Tracking and control stay at full rate. Only new identification evidence is slower.
    protected override get damagedOutput(): number { return 1; }

    public get IdentificationRate(): number
    {
        if (!this.effectiveness()) return 0;
        return this.status === eUnitStatus.Damaged ? DAMAGE_TUNING.identificationRate : 1;
    }

    /** The picture's random stream: bound at the first pass, when the encounter's streams are known. */
    private _stream: (() => number) | null = null;
    private _existence: (() => number) | null = null;
    private _identificationSeed: number | null = null;
    private readonly _picture: ICmsPicture = ContactCore.Create(() => this._stream!(), this.spec.set.contactCapacity, () => this._existence!());
    /** Whether the search radar was on at the last pass that ran the identity steps; null before the first. */
    private _radarWasOn: boolean | null = null;
    /** When the identity steps last ran, s: once a second, or with any look. */
    private _lastAged = -Infinity;

    /** This pass's recorded observations in capture order. */
    private _looks: readonly Look[] = [];

    public get Looks(): readonly Look[]
    {
        return this._looks;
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
    public Update(context: SenseContext, time: number, dt: number): void
    {
        this._stream ??= context.Random(eStreamPurpose.Tracker);
        this._existence ??= context.Random(eStreamPurpose.Existence);
        this._identificationSeed ??= Math.floor(context.Random(eStreamPurpose.Identification)() * 2 ** 32);
        if (context.CmsEffectiveness === 0)
        {
            this.UpdateOffline(context, time, dt);
            return;
        }
        const ship = context.Ship;
        const avionics = ship.units.avionics;
        const radar = ship.sensors.radar;
        const own = context.Own;
        const picture = this._picture;
        const log = new LookLog(time, picture.Miss);
        // Diffuse particles share one search and infrared history. The solid scene stays unchanged.
        const sky = Cms.Sky(context);
        avionics.radar.Observe(sky, time, dt, log);
        avionics.fireControl.Observe(context, time, dt, log);
        avionics.pcl.Observe(context, time, dt, log);
        avionics.esm.Observe(context, time, dt, log);
        avionics.irst.Observe(sky, time, dt, log);
        avionics.radar.ResolveImages(sky, log);
        this._looks = log.Looks;
        // Keep live fire-control and weapon references stable: their numbers are not given out again.
        const reserved = context.Reserved;
        if (radar.lock !== null) reserved.add(radar.lock);
        if (ship.weapons.salvo) reserved.add(ship.weapons.salvo.track);
        for (const request of ship.weapons.launches) reserved.add(request.track);
        picture.SetReservations(reserved);
        // Empty passes still age the picture. Only build the source index if the picture reads it.
        let sources: Map<number, Signature> | undefined;
        let images: Map<number, SourceState> | undefined;
        // Reports heard on the fleet net are their senders' cooperative reports.
        const reports: NetReport[] = [];
        for (const report of avionics.comms.Heard.values()) reports.push({ Source: report.From, Report: report });
        // A source no ship or object is: a ghost the radar, the ESM or the IRST keyed.
        const receiverImage = (source: number): SourceState | undefined =>
            avionics.radar.Ghosts.State(source, time) ?? avionics.esm.Ghosts.State(source, time) ?? avionics.irst.Ghosts.State(source, time);
        const continuation = picture.Integrate(log.Looks, time, own, (source) =>
        {
            if (sources === undefined)
            {
                sources = new Map();
                for (const other of sky.Others)
                {
                    sources.set(other.id, other);
                    if (!other.drfm) continue;
                    for (const ghost of other.drfm)
                    {
                        const image = drfmAim(own.pos, other, ghost);
                        if (image) (images ??= new Map()).set(ghost.key, image);
                    }
                }
            }
            // Repeater images have motion but no physical signature, reply or identity file.
            return sources.get(source) ?? images?.get(source) ?? receiverImage(source);
        }, reports, radar.lock);
        // The display draws each echo around the estimate of the contact the bridge shows for it.
        const estimateOf = (look: Look): ReturnType<ICmsPicture['EstimateOf']> =>
            look.Source === null ? null : picture.EstimateOf(look.Source, time);
        avionics.radar.RecordReturns(context, log.Looks, time, estimateOf);
        if (radar.lock !== null)
        {
            if (continuation === null || !context.HoldsFireControl(continuation)) avionics.fireControl.Lock(null);
            else if (continuation !== radar.lock) avionics.fireControl.Follow(continuation);
        }
        // Classification and BDA run once a second or with any look; IFF with them, or when the
        // radar was switched: only then can a status, a look or the ability to interrogate change.
        const aged = log.Looks.length > 0 || context.SampleIr || context.SampleEsm || time - this._lastAged >= 1;
        if (aged) this._lastAged = time;
        const enabled = radar.on && context.SearchEffectiveness > 0;
        const radarSwitched = this._radarWasOn !== enabled;
        this._radarWasOn = enabled;
        if (!aged && !radarSwitched)
        {
            return;
        }
        const review = { side: ship.identity.side, library: context.Library, time, creditRate: this.IdentificationRate,
            seed: this._identificationSeed, receiver: radar.spec, samples: sources };
        for (const contact of picture.Tracks)
        {
            if (contact.Number === 0) continue;
            const track = contact.Record;
            // Publish affiliation and the reply from the same pass, even on a switch-only tick.
            const previous = track.iff;
            // A delayed fleet position can refresh the fix without renewing an earlier reply.
            if (!enabled || track.status !== eTrackStatus.Confirmed) track.iff = undefined;
            else if (track.lastUpdate === time) contact.AcceptReply(context.Interrogate(track), time);
            else
            {
                const resultAt = previous ? track.replyAt ?? -Infinity : track.lastUpdate;
                if (time - resultAt > SENSOR_TUNING.tracker.sourceRecent_s[eTrackSource.Radar]) track.iff = undefined;
            }
            if (aged || previous !== track.iff)
            {
                contact.Identify(review);
                // A struck contact with no further emissions is MIA until it burns or transmits again
                // (waste heat alone is not evidence of continued activity).
                if (track.hitAt !== undefined)
                {
                    const sign = Math.max(track.hitAt, track.sourceSeen[eTrackSource.Esm] ?? -Infinity, track.plumeAt ?? -Infinity);
                    if (track.assessment === eAssessment.Hit && time - sign >= SENSOR_TUNING.radar.mia_s)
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

    /** Search and heat can observe a temporary cloud even though it is absent from the body list. */
    private static Sky(context: SenseContext): SenseContext
    {
        const cloud = context.Environment.activity?.Cloud;
        return cloud ? { ...context, Others: [...context.Others, cloud] } : context;
    }

    /**
     * Without the CMS no return becomes a contact: the contacts age into DR, no LOCK, no IFF. The
     * radar keeps its own display, its echoes still show, untracked; the ESM receiver still drives the RWR.
     */
    private UpdateOffline(context: SenseContext, time: number, dt: number): void
    {
        const avionics = context.Ship.units.avionics;
        avionics.irst.Forget();
        avionics.fireControl.Lock(null);
        const log = new LookLog(time, Cms.IgnoreMiss);
        const sky = Cms.Sky(context);
        avionics.radar.Observe(sky, time, dt, log);
        avionics.radar.ResolveImages(sky, log);
        avionics.radar.RecordReturns(sky, log.Looks, time, () => null);
        this._looks = [];
        this._picture.Integrate([], time, context.Own, () => undefined);
        // Withdraw live authentication on the outage tick. Let existing statements age
        // on the same clock as the online picture, with no credit for new measurements.
        const aged = time - this._lastAged >= 1;
        if (aged) this._lastAged = time;
        const review = { side: context.Ship.identity.side, library: context.Library, time, creditRate: 0 };
        for (const contact of this._picture.Tracks)
        {
            if (!contact.Number || !aged && contact.Record.iff === undefined) continue;
            contact.Record.iff = undefined;
            contact.Identify(review);
        }
        avionics.esm.Observe(context, time, dt, new LookLog(time, Cms.IgnoreMiss));
    }

    /** Offline receivers still drive the displays. No failed check reaches the CMS. */
    private static IgnoreMiss(): void
    {
    }

    public override copy(): Cms
    {
        return this.copyStateTo(new Cms(this.spec));
    }
}
