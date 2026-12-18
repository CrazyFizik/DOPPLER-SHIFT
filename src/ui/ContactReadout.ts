import { RadialDisplay } from './RadialDisplay';
import type { eSide } from '../sim/ship/enums';
import { eCategory, eAssessment, eFireControlMode, eTrackMode, eTrackSource, eTrackStatus } from '../sim/sensors/enums';
import { ContactSymbol } from '../game/ContactSymbol';
import { eGuidanceLaw } from '../sim/weapons/enums';
import { InformationLadder, type DisplayReading } from '../sim/sensors/InformationLadder';
import { SHIP_TYPES } from '../sim/ship/registry';
import type { OwnTorpedoView, ShipView, TrackView } from '../sim/ship/view';
import { angleOf, length, sub, type Vec2 } from '../sim/vec';

/** A field on either target card. Stale values are remembered and shown dimmed. */
export interface IContactField
{
    label: string;
    value: string;
    stale?: boolean;
    title?: string;
    lamps?: { letter: string; on: boolean }[];
}

/** One interpretation of a published contact for the bridge list and both cards. */
export class ContactReadout
{
    public static readonly Law: Readonly<Record<eGuidanceLaw, string>> = {
        [eGuidanceLaw.Pursuit]: 'PP',
        [eGuidanceLaw.Proportional]: 'PN',
        [eGuidanceLaw.Augmented]: 'APN',
    };

    private static readonly Kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
    private static readonly ClassCodes = new Map<string, string>(Object.values(SHIP_TYPES).map(entry => [entry.name, entry.prefix]));
    public readonly Bearing: string = '—';
    public readonly Range: string = '—';
    public readonly SortRange: number = Infinity;
    public readonly Radial: string = '—';
    public readonly Speed: string = '—';
    public readonly Course: string = '—';
    public readonly RangeStep?: number;
    public readonly BearingStep?: number;
    public readonly SpeedTitle?: string;

    /** The last part of a burn can empty the tank in the same step. Never round a live balance to zero. */
    public static Drive(round: OwnTorpedoView): string
    {
        const left = round.deltaVLeft;
        if (left <= 0) return 'DRY 0.00 km/s';
        const value = left < 0.01 ? '<0.01' : left.toFixed(2);
        return (round.burning ? 'BURN ' : 'COAST ') + value + ' km/s';
    }

    public static Duration(seconds: number): string
    {
        const whole = Math.max(0, Math.round(seconds));
        const h = Math.floor(whole / 3600);
        const m = String(Math.floor(whole / 60) % 60).padStart(2, '0');
        const s = String(whole % 60).padStart(2, '0');
        return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
    }

    /** Keep both cards on the same clock. Observation age, range age and time in LOST differ. */
    public static Lifecycle(track: TrackView): string
    {
        const mode = track.status === eTrackStatus.Lost ? eTrackMode.Lost
            : track.mode ?? (track.status === eTrackStatus.Confirmed ? eTrackMode.Tracking : eTrackMode.DeadReckoning);
        if (track.assessment === eAssessment.Hit) return `${mode} HIT`;
        if (track.assessment) return track.assessment;
        if (mode === eTrackMode.Passive) return `${mode} ${ContactReadout.Duration(track.sinceRange ?? track.age)}`;
        if (mode === eTrackMode.Lost) return track.lostAge === undefined ? mode : `${mode} ${ContactReadout.Duration(track.lostAge)}`;
        if (mode === eTrackMode.DeadReckoning || mode === eTrackMode.Datum) return `${mode} ${ContactReadout.Duration(track.age)}`;
        return mode;
    }

    /** One R lamp covers both radars. Its tooltip can name the contributors independently. */
    public static Channels(view?: ShipView, track?: TrackView): IContactField
    {
        const sources = [eTrackSource.Radar, eTrackSource.Passive, eTrackSource.Esm, eTrackSource.Infrared];
        const beams: string[] = [];
        if (track?.searchStage) beams.push('NSR ' + track.searchStage);
        const mode = view?.radar.fireControlMode;
        if (view && track && view.lock === track.number && (mode === eFireControlMode.Track || mode === eFireControlMode.Illuminate))
            beams.push('FCR ' + mode);
        const radar = beams.length ? beams.join(', ') : 'Radar';
        return {
            label: 'CHN', value: sources.join(' '),
            title: `R  ${radar} · P  Passive radar · E  ESM · I  Infrared`,
            lamps: sources.map(letter => ({ letter, on: track?.sources.includes(letter) ?? false })),
        };
    }

    /** A provisional label is a reading aid. It never certifies a side or creates a report. */
    public static Affiliation(track: TrackView, observer: eSide): string
    {
        return new ContactSymbol(track, observer).Iff;
    }

    /** Follow the same precedence as the name. Use memory only if there is no current class estimate. */
    public static ClassLabel(track: TrackView, compact: boolean): { value: string; stale: boolean; title?: string }
    {
        const current = track.iff ?? (track.claimStale ? undefined : track.claim?.reply);
        const reply = current ?? (track.inert || track.classGuess ? undefined : track.claim?.reply ?? track.lastIff);
        const project = track.designGuess?.split('-class ')[0];
        const source = current?.shipClass ? 'Declared project' : 'Project estimate';
        const title = project ? `${source} / ${ContactReadout.Estimate(project, track.designSure)}` : undefined;
        if (project && track.category === eCategory.Debris && !current)
            return { value: `DEBRIS · ${ContactReadout.Estimate(project, track.designSure)}`, stale: false, title };
        if (reply)
        {
            const type = SHIP_TYPES[reply.shipType];
            const label = compact ? type.prefix : type.name;
            return { value: reply.rank ? `${label} ${reply.rank}` : label, stale: !current, title };
        }
        let value = compact ? '—' : 'Unknown';
        if (track.classGuess)
        {
            const label = compact ? (ContactReadout.ClassCodes.get(track.classGuess) ?? track.classGuess).toUpperCase() : track.classGuess;
            value = ContactReadout.Estimate(label, track.classSure);
        }
        else if (track.category || track.rankGuess)
        {
            value = ContactReadout.Estimate(track.category ?? 'VESSEL', track.categorySure);
        }
        if (track.rankGuess) value += ' ' + ContactReadout.Estimate(track.rankGuess, track.rankSure);
        return { value, stale: false, title };
    }

    private static Estimate(label: string, firm?: boolean): string
    {
        return firm ? label : label + '?';
    }

    public constructor(track: TrackView, origin: Vec2, k: number = InformationLadder.Confidence)
    {
        if (track.mode === eTrackMode.Datum || track.mode === eTrackMode.Lost || track.status === eTrackStatus.Lost) return;
        if (track.acceleration !== undefined && track.acceleration > 0) this.SpeedTitle = 'Acceleration observed during this contact';
        const offset = track.pos === null || track.mode === eTrackMode.Bearing ? null : sub(track.pos, origin);
        let bearing: DisplayReading | null;
        if (offset === null)
        {
            // A line has no distance. Its transverse error is already an angle in radians.
            bearing = InformationLadder.Bearing(track.bearing, track.errCross, k);
        }
        else
        {
            const distance = length(offset);
            const angle = angleOf(offset);
            const rotation = angle - (track.errAxis ?? track.bearing);
            const c = Math.cos(rotation);
            const s = Math.sin(rotation);
            // The ellipse axes stay fixed in space between looks. Project them onto the current
            // line of sight and include the same additional drift as the displayed ellipse.
            const drift = Math.max(0, track.uncertainty - Math.hypot(track.errAlong, track.errCross));
            const along = track.errAlong + drift;
            const cross = track.errCross + drift;
            const rangeError = Math.hypot(c * along, s * cross);
            const transverse = Math.hypot(s * along, c * cross);
            bearing = distance > 0 ? InformationLadder.Bearing(angle, transverse / distance, k) : null;
            const range = InformationLadder.Scalar(distance, rangeError, InformationLadder.Kilometres, k);
            if (range !== null)
            {
                this.Range = ContactReadout.Kilometres.format(range.Value);
                this.SortRange = range.Value;
                this.RangeStep = range.Step;
            }
        }
        if (bearing !== null)
        {
            this.Bearing = ContactReadout.Degrees(bearing.Value);
            this.BearingStep = bearing.Step;
        }
        const radial = k === InformationLadder.Confidence && track.radialDisplay !== undefined
            ? track.radialDisplay : RadialDisplay.Read(track, k);
        if (radial !== null) this.Radial = ContactReadout.Velocity(radial, true);
        if (!offset || !track.mature || track.velocitySigma === undefined) return;
        const speed = length(track.vel);
        const measured = InformationLadder.Scalar(speed, track.velocitySigma, InformationLadder.KilometresPerSecond, k);
        if (measured === null) return;
        this.Speed = ContactReadout.Velocity(measured, false);
        if (speed === 0) return;
        const course = InformationLadder.Bearing(angleOf(track.vel), track.velocitySigma / speed, k);
        if (course !== null) this.Course = ContactReadout.Degrees(course.Value);
    }

    public get DistanceLabel(): string
    {
        return this.Range === '—' ? '—' : this.Range + ' km';
    }

    public get BearingTitle(): string | undefined
    {
        return this.BearingStep === undefined ? undefined : `Bearing rounded to ${this.BearingStep}°`;
    }

    public get RangeTitle(): string | undefined
    {
        return this.RangeStep === undefined ? undefined : `Range rounded to ${ContactReadout.Kilometres.format(this.RangeStep)} km`;
    }

    public get RadialLabel(): string
    {
        return this.Radial === '—' ? '—' : this.Radial + ' km/s';
    }

    public get SpeedLabel(): string
    {
        return this.Speed === '—' ? '—' : this.Speed + ' km/s';
    }

    private static Degrees(value: number): string
    {
        return String(value).padStart(3, '0') + '°';
    }

    private static Velocity(reading: DisplayReading, signed: boolean): string
    {
        const decimals = Math.max(0, -Math.floor(Math.log10(reading.Step)));
        const sign = !signed || reading.Value === 0 ? '' : reading.Value < 0 ? '−' : '+';
        return sign + Math.abs(reading.Value).toFixed(decimals);
    }
}
