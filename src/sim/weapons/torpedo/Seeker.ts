import { TorpedoComponent } from './TorpedoComponent';
import { shadowed, type SpaceObject } from '../../environment';
import type { IFireControlBlueprint } from '../../sensors/catalog/RadarBlueprints';
import { MarkerMotion } from '../../sensors/MarkerMotion';
import { RadarEquation } from '../../sensors/radar/RadarEquation';
import { eObjectKind } from '../../sensors/enums';
import { Signature, type ISignature } from '../../sensors/signals/Signature';
import { angleOf, sub, wrapAngle, type Vec2 } from '../../vec';
import { eFixSource, eGuidanceMode, eGuidanceState, eTorpedoComponent } from '../enums';
import type { RoundState } from './RoundState';
import type { IBearing } from '../guidance/AimPoint';
import { TargetEstimate } from '../guidance/TargetEstimate';
import { SeekerContact } from './SeekerContact';
import {
    activeSnr, antiRadiationMargin, inView, irPickupRange,
    SEEKER_SNR, seekerNoise, semiActiveSnr,
} from '../physics/seekerSignals';
import { GuidanceFit } from '../catalog/GuidanceFit';
import type { SeekerGeometry, TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import { SameTime } from '../../clock';
import { ThrustProfile } from './ThrustProfile';

/** End-time beam geometry in the physical scene. It is never part of the tactical picture or guidance packet. */
export interface Illumination
{
    readonly from: Readonly<Vec2>;
    readonly bearing: number;
    readonly halfWidth: number;
    readonly illuminated: number;
    readonly transmitter: IFireControlBlueprint;
    readonly effectiveness: number;
}

export interface ReceiverScene
{
    readonly signatures: readonly ISignature[];
    readonly bodies?: readonly SpaceObject[];
    readonly beam: Illumination | null;
}

type Receiver = Pick<RoundState, 'ownerId' | 'id' | 'pos' | 'vel'>;

/** A source beyond a stop may still contribute noise inside the field. */
interface LocalScene extends ReceiverScene
{
    readonly candidates: readonly ISignature[];
}

/** Only an accepted local observation can carry the proximity indication. */
export interface ReceiverObservation
{
    readonly Bearing: IBearing;
    readonly Close: boolean;
}

/** A physical return, a virtual echo and the transmitter behind that echo have distinct identities. */
export class Seeker extends TorpedoComponent
{
    private readonly _model: TorpedoBlueprint;
    private readonly _priority: readonly eGuidanceMode[];
    private readonly _geometry: SeekerGeometry;
    private readonly _axis_rad: number;
    private readonly _canSearch: boolean;
    private _acquired: boolean;
    private _mode: eGuidanceMode | null;
    private _target: number | null;
    private _echo: number | null;
    private _repeater: number | null;

    public constructor(model: TorpedoBlueprint, state: Readonly<Pick<RoundState,
        'mode' | 'homing' | 'seekerAcquired' | 'lastSource' | 'virtualHoming' | 'virtualSourceId' | 'aim' | 'seekerAxis_rad'>>)
    {
        super(eTorpedoComponent.Seeker);
        this._model = model;
        this._priority = GuidanceFit.Modes(model);
        if (!this._priority.length || !model.seekerGeometry) throw new Error('Empty seeker package');
        this._geometry = model.seekerGeometry;
        // Older snapshots have only the last available direction.
        const axis = state.seekerAxis_rad ?? state.aim.bearing?.Angle_rad;
        if (axis === undefined || !Number.isFinite(axis)) throw new RangeError('Invalid seeker axis');
        this._axis_rad = wrapAngle(axis);
        this._canSearch = GuidanceFit.PassiveSearch(model) || !!model.seeker.active;
        this._acquired = SeekerContact.HasTarget(state) || (state.seekerAcquired ?? state.lastSource === eFixSource.Receiver);
        this._mode = state.mode;
        this._target = state.homing;
        this._echo = state.virtualHoming ?? null;
        this._repeater = state.virtualSourceId ?? null;
    }

    public get Enabled(): boolean { return !this.Failed; }
    public get Axis_rad(): number { return this._axis_rad; }
    public get Acquired(): boolean { return this._acquired; }
    public get State(): eGuidanceState
    {
        if (this._target !== null || this._echo !== null) return eGuidanceState.Track;
        return this._acquired ? eGuidanceState.Memory : eGuidanceState.Search;
    }
    public get Mode(): eGuidanceMode | null { return this._mode; }
    public get Target(): number | null { return this._target; }
    public get Echo(): number | null { return this._echo; }
    public get Repeater(): number | null { return this._repeater; }

    public override Fail(): void
    {
        super.Fail();
        this._mode = null;
        this._target = null;
        this._echo = null;
        this._repeater = null;
    }

    /** Try the entire fitted order again after a fallback. A prediction cannot refresh the fix clock. */
    public Sample(round: Receiver & Pick<RoundState, 'completedAt' | 'launchVelocity' | 'deltaVLeft' | 'aim'>, scene: ReceiverScene,
        time: number, dt: number): ReceiverObservation | null
    {
        if (this.Failed) return null;
        const prior = round.aim.bearing;
        if (!prior) throw new Error('A seeker requires a directional cue');
        const previousTarget = this._target ?? this._repeater;
        const previousMode = this._mode;
        const elapsed = time - round.aim.time;
        const consecutive = previousTarget !== null && elapsed > 0 && SameTime(elapsed, dt);
        this._target = null;
        this._echo = null;
        this._repeater = null;

        // Include every local path, including jammers and repeaters. A ship may have a different horizon.
        const bodies = scene.bodies;
        const signatures = bodies?.length ? scene.signatures.filter(body =>
            !shadowed(bodies, round.pos, body.pos, body.id)) : scene.signatures;
        const { fov_deg: field, gimbalLimit_deg: limit } = this._geometry;
        const candidates = signatures.filter(body => this.Candidate(round, body)
            && inView(limit, round.pos, this._axis_rad, body.pos));
        const local: LocalScene = { ...scene, signatures, candidates };
        const release = round.completedAt === undefined && !this._acquired;
        const search = !release && previousTarget === null && this._canSearch;
        const center = release || search ? this._axis_rad
            : this.FieldCenter(round, local, previousTarget, previousMode, prior.Angle_rad);
        const halfAngle = search ? limit : field;

        for (const mode of this._priority)
        {
            // A weak return under assigned illumination cannot turn on the backup transmitter.
            if (!this.Listening(mode, local)) continue;
            this._mode = mode;
            const target = this.Acquire(round, local, mode, center, halfAngle);
            if (!target) continue;
            this._acquired = true;
            const offset = sub(target.pos, round.pos);
            const angle = angleOf(offset);
            const infrared = mode === eGuidanceMode.Infrared;
            const radar = mode === eGuidanceMode.Active || mode === eGuidanceMode.SemiActive;
            // A captured RF signal can bias closure. ARM still follows the physical emitter.
            const ghost = infrared ? null : MarkerMotion.Signal(target, round.pos, this.RadarEirp(mode, local.beam));
            if (radar && ghost)
            {
                this._echo = ghost.key;
                this._repeater = target.id;
            }
            else this._target = target.id;

            const rate = consecutive && target.id === previousTarget && mode === previousMode
                ? wrapAngle(angle - prior.Angle_rad) / elapsed : null;
            const radial = infrared ? undefined : Signature.RadialVelocity(round, target) + (ghost?.radial_kms ?? 0);
            const bearing = { Angle_rad: angle, Rate_rad_s: rate, ...(radial !== undefined && { Radial_kms: radial }) };
            const closing = TargetEstimate.Closing(bearing, sub(round.vel, round.launchVelocity));
            const close = ThrustProfile.Close(this._model.motor, round.deltaVLeft, this.Range(round, target),
                closing, this._model.fuse.proximity_km);
            return { Bearing: bearing, Close: close };
        }
        return null;
    }

    private Listening(mode: eGuidanceMode, scene: ReceiverScene): boolean
    {
        return !(mode === eGuidanceMode.Active && scene.beam && this._model.seeker.semiActive);
    }

    /** A held signal moves the field. A silent source cannot point the head at a neighbour. */
    private FieldCenter(round: Receiver, scene: LocalScene, previous: number | null, mode: eGuidanceMode | null,
        prior: number): number
    {
        if (previous === null || mode === null || !this.Listening(mode, scene)) return prior;
        const source = scene.candidates.find(body => body.id === previous);
        if (!source) return prior;
        const angle = angleOf(sub(source.pos, round.pos));
        const signal = this.Acquire(round, { ...scene, candidates: [source] }, mode, angle, this._geometry.fov_deg);
        return signal ? angle : prior;
    }

    /** Evaluate one fitted channel without changing acquisition history. */
    private Acquire(round: Receiver, scene: LocalScene, mode: eGuidanceMode, center: number,
        halfAngle: number): ISignature | null
    {
        if (mode === eGuidanceMode.Infrared) return this.Infrared(round, scene, center, halfAngle);
        if (mode === eGuidanceMode.AntiRadiation) return this.Radio(round, scene, center, halfAngle);
        return this.Radar(round, scene, mode, center, halfAngle);
    }

    private Infrared(round: Receiver, scene: LocalScene, center: number, halfAngle: number): ISignature | null
    {
        const sensor = this._model.seeker.infrared;
        let best: ISignature | null = null;
        let bestHeat = 0;
        for (const body of scene.candidates)
        {
            if (body.ir <= 0 || !inView(halfAngle, round.pos, center, body.pos)) continue;
            const distance = this.Range(round, body);
            if (distance === 0) continue;
            const range = Math.max(1, distance);
            if (range > irPickupRange(sensor, body.ir)) continue;
            const heat = body.ir / (range * range);
            if (heat <= bestHeat) continue;
            best = body;
            bestHeat = heat;
        }
        return best;
    }

    private Radio(round: Receiver, scene: LocalScene, center: number, halfAngle: number): ISignature | null
    {
        const sensor = this._model.seeker.antiRadiation!;
        let best: ISignature | null = null;
        let bestPower = 0;
        for (const body of scene.candidates)
        {
            if (!inView(halfAngle, round.pos, center, body.pos)) continue;
            const loud = antiRadiationMargin(sensor, body, round.id, round.pos);
            if (loud < 1 || loud <= bestPower) continue;
            const offset = sub(body.pos, round.pos);
            if (offset.x === 0 && offset.y === 0) continue;
            best = body;
            bestPower = loud;
        }
        return best;
    }

    private Radar(round: Receiver, scene: LocalScene, mode: eGuidanceMode, center: number,
        halfAngle: number): ISignature | null
    {
        const beam = mode === eGuidanceMode.SemiActive ? scene.beam : null;
        let snr: (body: ISignature, rcs: number) => number;
        const fov = this._geometry.fov_deg;
        // A wide search tests several possible look directions. The instantaneous noise lobe stays narrow.
        const receiver = mode === eGuidanceMode.SemiActive ? this._model.seeker.semiActive! : this._model.seeker.active!;
        const fixedNoise = halfAngle === fov ? seekerNoise(receiver, round.pos, center, scene.signatures, fov) : null;
        const noise = (body: ISignature): number => fixedNoise ?? seekerNoise(receiver, round.pos, angleOf(sub(body.pos, round.pos)), scene.signatures, fov);
        if (mode === eGuidanceMode.SemiActive)
        {
            if (!beam || !scene.signatures.some(body => body.id === beam.illuminated && this.Candidate(round, body))) return null;
            const sensor = this._model.seeker.semiActive!;
            snr = (body, rcs) => semiActiveSnr(sensor, beam.transmitter, beam.effectiveness, rcs,
                Math.hypot(body.pos.x - beam.from.x, body.pos.y - beam.from.y), this.Range(round, body)) / noise(body);
        }
        else
        {
            const sensor = this._model.seeker.active!;
            snr = (body, rcs) => activeSnr(sensor, rcs, this.Range(round, body)) / noise(body);
        }

        const radarEirp = this.RadarEirp(mode, beam);
        let best: ISignature | null = null;
        let score = 0;
        for (const body of scene.candidates)
        {
            if (beam && body.id !== beam.illuminated && body.kind !== eObjectKind.Chaff) continue;
            if (beam && scene.bodies?.length && shadowed(scene.bodies, beam.from, body.pos, body.id)) continue;
            if (beam && Math.abs(wrapAngle(angleOf(sub(body.pos, beam.from)) - beam.bearing)) > beam.halfWidth) continue;
            if (!inView(halfAngle, round.pos, center, body.pos)) continue;
            const physicalRange = this.Range(round, body);
            if (physicalRange === 0) continue;
            const ghost = MarkerMotion.Signal(body, round.pos, radarEirp);
            const rcs = ghost ? MarkerMotion.Power(body, physicalRange, radarEirp) : Signature.CrossSection(body, beam?.from ?? round.pos);
            const signalSnr = snr(body, rcs);
            if (signalSnr < SEEKER_SNR || signalSnr <= score) continue;
            best = body;
            score = signalSnr;
        }
        return best;
    }

    private RadarEirp(mode: eGuidanceMode, beam: Illumination | null): number | undefined
    {
        if (mode === eGuidanceMode.SemiActive && beam)
        {
            const tx = beam.transmitter;
            return beam.effectiveness * RadarEquation.PeakPower_W(tx)
                * RadarEquation.AntennaGain({ aperture_m2: tx.aperture_m2, band_GHz: tx.emission.band_GHz });
        }
        if (mode === eGuidanceMode.Active && this._model.seeker.active)
        {
            const tx = this._model.seeker.active;
            return RadarEquation.PeakPower_W(tx)
                * RadarEquation.AntennaGain({ aperture_m2: tx.aperture_m2, band_GHz: tx.emission.band_GHz });
        }
        return undefined;
    }

    private Candidate(round: Receiver, body: ISignature): boolean
    {
        // Every other return competes on its signal alone, including another launch from this bay.
        return body.id !== round.ownerId && body.id !== round.id;
    }

    private Range(round: Receiver, body: Pick<ISignature, 'pos'>): number
    {
        return Math.hypot(body.pos.x - round.pos.x, body.pos.y - round.pos.y);
    }
}
