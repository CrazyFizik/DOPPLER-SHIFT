import { RadialDisplay } from './RadialDisplay';
import type { eSide } from '../sim/ship/enums';
import { eCategory, eAssessment, eFireControlMode, eTrackMode, eTrackSource, eTrackStatus } from '../sim/sensors/enums';
import { ContactSymbol } from '../game/ContactSymbol';
import { eFixSource, eGuidanceLaw, eGuidanceMode, eGuidanceState, eNavigationPhase, eThrustPhase } from '../sim/weapons/enums';
import { InformationLadder, type IDisplayReading } from '../sim/sensors/InformationLadder';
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
    public static readonly FieldDescriptions: Readonly<Record<string, string>> = {
        NAME: 'Identified vessel callsign or IFF name',
        TYP: 'Estimated object category, ship type and rank',
        CLS: 'Estimated ship class (project) or torpedo model',
        IFF: 'Observed affiliation (FRIENDLY, NEUTRAL, ENEMY, HOSTILE, UNKNOWN)',
        BRG: 'True bearing from own ship (000° north, clockwise)',
        RNG: 'Measured or estimated range from own ship',
        ERR: '2σ position or bearing uncertainty',
        TQ: 'Track quality (0 to 1, rises with sustained observations)',
        RV: 'Radial velocity: minus (−) closing, plus (+) opening',
        'RV EST': 'Estimated radial velocity from tracked motion: minus (−) closing, plus (+) opening',
        CRS: 'Estimated true course of travel',
        SPD: 'Estimated linear speed',
        CPA: 'Closest point of approach if neither ship manoeuvres',
        TCPA: 'Time until closest point of approach',
        LCD: 'Track lifecycle mode (TEN, ACQ, TRK, BRG, PSV, DR, DATUM, LOST)',
        CHN: 'Active sensor channels feeding this track: R Radar, P Passive PCL, E ESM, I IRST',
        TGT: 'Assigned target track number',
        TARGET: 'Assigned target track number',
        FLT: 'Elapsed flight time since launch',
        FLIGHT: 'Elapsed flight time since launch',
        'ΔV': 'Remaining and total delta-v budget',
        PHASE: 'Guidance phase and steering law',
        HEAD: 'Current receiver channel or search state. CLS shows the fitted model.',
        GUIDE: 'Current guidance evidence source',
        FUSE: 'Proximity warhead arming state',
        TYPE: 'Charted station type',
        SIDE: 'Controlling faction',
        SIZE: 'Charted station diameter',
        BASED: 'Fleet groups stationed here',
        TASK: 'Current rescue vessel phase',
        ETA: 'Estimated time of arrival',
        REPAIR: 'Remaining repair time alongside',
    };

    public static readonly Law: Readonly<Record<eGuidanceLaw, string>> = {
        [eGuidanceLaw.Pursuit]: 'PP',
        [eGuidanceLaw.LeadPursuit]: 'LP',
        [eGuidanceLaw.PureProportional]: 'PPN',
        [eGuidanceLaw.TrueProportional]: 'TPN',
        [eGuidanceLaw.Augmented]: 'APN',
    };

    public static readonly Navigation: Readonly<Record<eNavigationPhase, string>> = {
        [eNavigationPhase.Initial]: 'INIT',
        [eNavigationPhase.Midcourse]: 'MID',
        [eNavigationPhase.Terminal]: 'TERM',
    };

    private static readonly Channel: Readonly<Record<eGuidanceMode, string>> = {
        [eGuidanceMode.SemiActive]: 'SARH',
        [eGuidanceMode.Active]: 'ARH',
        [eGuidanceMode.AntiRadiation]: 'RF',
        [eGuidanceMode.Infrared]: 'IR',
        [eGuidanceMode.Command]: 'CMD',
    };

    private static readonly Kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
    public readonly Bearing: string = '—';
    public readonly Range: string = '—';
    public readonly Radial: string = '—';
    public readonly Speed: string = '—';
    public readonly Course: string = '—';
    public readonly RangeStep?: number;
    public readonly BearingStep?: number;
    public readonly SpeedTitle?: string;

    public static Head(round: OwnTorpedoView): string
    {
        if (!round.hasSeeker) return 'NONE';
        if (round.seekerState === null) return 'CLOSED';
        // Radar transmission matters even without a fix. A passive search tries both channels.
        const radar = round.mode === eGuidanceMode.Active || round.mode === eGuidanceMode.SemiActive
            ? ContactReadout.Channel[round.mode] : null;
        if (round.seekerState === eGuidanceState.Memory) return radar ? radar + ' MEM' : 'MEMORY';
        if (round.seekerState === eGuidanceState.Search || round.mode === null) return radar ? radar + ' SEARCH' : 'SEARCH';
        return ContactReadout.Channel[round.mode];
    }

    public static Guidance(round: OwnTorpedoView): string
    {
        if (round.guidanceState === eGuidanceState.Waiting) return 'WAIT POS';
        if (!round.hasSeeker && round.mode === null) return 'NO CMD';
        if (round.guidanceState === eGuidanceState.Memory) return 'MEMORY';
        if (round.guidanceState === eGuidanceState.Search) return 'CUE';
        if (round.lastSource === eFixSource.Receiver) return 'HEAD TRK';
        if (!round.hasSeeker) return round.rangeHeld ? 'CMD TRK' : 'CMD PSV';
        return 'SHIP TRK';
    }

    /** NAV has one line for the navigation task, receiver or link, and fitted computer. */
    public static Flight(round: OwnTorpedoView): string
    {
        const source = round.hasSeeker ? ContactReadout.Head(round)
            : round.mode === eGuidanceMode.Command ? 'CMD' : 'NO CMD';
        return [ContactReadout.Navigation[round.navigationPhase], source, ContactReadout.Law[round.law]].join(' ');
    }

    /** Packet age and the age of the observation it carries answer different questions. */
    public static Support(round: OwnTorpedoView, now: number): IContactField
    {
        const age = round.lastShipUpdate === null ? 'WAIT' : ContactReadout.Duration(now - round.lastShipUpdate);
        return { label: 'LINK', value: round.linked ? age : 'NONE', title: 'Time since last ship update' };
    }

    public static Evidence(round: OwnTorpedoView, now: number): IContactField
    {
        const observation = ContactReadout.Duration(now - round.sourceTime);
        const range = round.rangedAt === null ? '—' : ContactReadout.Duration(now - round.rangedAt);
        return { label: 'AGE', value: observation + ' / ' + range, title: 'Observation age / range measurement age' };
    }

    /** The last part of a burn can empty the tank in the same step. Never round a live balance to zero. */
    public static Drive(round: OwnTorpedoView): string
    {
        const left = round.deltaVLeft;
        if (left <= 0) return 'DRY 0.00 KM/S';
        const value = left < 0.01 ? '<0.01' : left.toFixed(2);
        const task = round.thrustPhase === eThrustPhase.Coast && round.burning ? 'TURN' : round.thrustPhase.toUpperCase();
        return task + ' ' + value + ' KM/S';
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
            title: `R  ${radar} / P  Passive radar / E  ESM / I  Infrared`,
            lamps: sources.map(letter => ({ letter, on: track?.sources.includes(letter) ?? false })),
        };
    }

    /** A provisional label is a reading aid. It never certifies a side or creates a report. */
    public static Affiliation(track: TrackView, observer: eSide): string
    {
        return new ContactSymbol(track, observer).Iff;
    }

    /** Object category, ship type and rank ladder (VESSEL -> VESSEL IV -> PATROL BOAT IV). */
    public static TypeLabel(track: TrackView): { value: string; stale: boolean }
    {
        const current = track.iff ?? (track.claimStale ? undefined : track.claim?.reply);
        if (track.category === eCategory.Debris && track.wreck && !current)
            return { value: ContactReadout.Estimate('WRECK', track.categorySure), stale: false };
        const reply = current ?? (track.inert || track.classGuess ? undefined : track.claim?.reply ?? track.lastIff);
        if (reply)
        {
            const label = SHIP_TYPES[reply.shipType].name.toUpperCase();
            return { value: reply.rank ? `${label} ${reply.rank}` : label, stale: !current };
        }
        let value = '—';
        if (track.classGuess)
        {
            value = ContactReadout.Estimate(track.classGuess.toUpperCase(), track.classSure);
        }
        else if (track.category || track.rankGuess)
        {
            value = ContactReadout.Estimate((track.category ?? eCategory.Vessel).toUpperCase(), track.categorySure);
        }
        if (track.rankGuess) value += ' ' + ContactReadout.Estimate(track.rankGuess, track.rankSure);
        return { value, stale: false };
    }

    /** Ship class (project) readout, independent of hull type and rank (e.g. SWIFT-CLASS). */
    public static ProjectLabel(track: TrackView): { value: string; stale: boolean; title?: string }
    {
        const current = track.iff ?? (track.claimStale ? undefined : track.claim?.reply);
        if (current?.shipClass)
        {
            const label = ContactReadout.FormatProject(current.shipClass);
            return { value: label, stale: false, title: `Declared project / ${label}` };
        }
        if (track.designGuess)
        {
            const label = ContactReadout.Estimate(ContactReadout.FormatProject(track.designGuess), track.designSure);
            return { value: label, stale: false, title: `Project estimate / ${label}` };
        }
        const remembered = track.inert ? undefined : track.claim?.reply ?? track.lastIff;
        if (remembered?.shipClass)
        {
            const label = ContactReadout.FormatProject(remembered.shipClass);
            return { value: label, stale: true, title: `Last declared project / ${label}` };
        }
        return { value: '—', stale: false };
    }

    private static FormatProject(name: string): string
    {
        return name.replace(/-class(?:\s+.*)?$/i, '').trim().toUpperCase() + '-CLASS';
    }

    private static Estimate(label: string, firm?: boolean): string
    {
        return firm ? label : label + '?';
    }

    public constructor(track: TrackView, origin: Vec2, k: number = InformationLadder.Confidence)
    {
        if (track.mode === eTrackMode.Datum || track.mode === eTrackMode.Lost || track.status === eTrackStatus.Lost) return;
        if (track.acceleration && track.acceleration > 0 && track.accelerationSpan && track.accelerationAge !== undefined)
        {
            // Round down to avoid overstating a lower limit.
            const tenths = Math.floor(track.acceleration * 1_000 * 10);
            const span = ContactReadout.Duration(track.accelerationSpan);
            const age = ContactReadout.Duration(track.accelerationAge);
            if (tenths > 0) this.SpeedTitle = `Observed ≥${(tenths / 10).toFixed(1)} m/s² over ${span} / ${age} ago`;
        }
        const offset = track.pos === null || track.mode === eTrackMode.Bearing ? null : sub(track.pos, origin);
        let bearing: IDisplayReading | null;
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
            bearing = track.bearingAvailable !== false && distance > 0
                ? InformationLadder.Bearing(angle, transverse / distance, k) : null;
            const range = InformationLadder.Scalar(distance, rangeError, InformationLadder.Kilometres, k);
            if (range !== null)
            {
                this.Range = ContactReadout.Kilometres.format(range.Value);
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
        const measured = InformationLadder.Speed(speed, track.velocitySigma, k);
        if (measured === null) return;
        this.Speed = ContactReadout.Velocity(measured, false);
        if (speed === 0) return;
        const course = InformationLadder.Bearing(angleOf(track.vel), track.velocitySigma / speed, k);
        if (course !== null) this.Course = ContactReadout.Degrees(course.Value);
    }

    public get DistanceLabel(): string
    {
        return this.Range === '—' ? '—' : this.Range + ' KM';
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
        return this.Radial === '—' ? '—' : this.Radial + ' KM/S';
    }

    public get SpeedLabel(): string
    {
        return this.Speed === '—' ? '—' : this.Speed + ' KM/S';
    }

    private static Degrees(value: number): string
    {
        return String(value).padStart(3, '0') + '°';
    }

    private static Velocity(reading: IDisplayReading, signed: boolean): string
    {
        const decimals = Math.max(0, -Math.floor(Math.log10(reading.Step)));
        const sign = !signed || reading.Value === 0 ? '' : reading.Value < 0 ? '−' : '+';
        return sign + Math.abs(reading.Value).toFixed(decimals);
    }
}
