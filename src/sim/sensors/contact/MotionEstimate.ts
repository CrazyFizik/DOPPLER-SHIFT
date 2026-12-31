import { fromAngle, wrapAngle, type Vec2 } from '../../vec';
import { eMotionNoiseModel, eTrackQualityModel } from '../enums';
import type { IObservation } from '../Observation';
import type { ICooperativeReport, IKinematics } from '../picture/IContactPicture';
import { CmsTuning } from '../units/CmsTuning';
import { AxisError } from './AxisError';
import { ContactOffset } from './ContactOffset';
import { MotionNoise } from './MotionNoise';
import { PlanarError } from './PlanarError';
import type { SensorHistory } from './SensorHistory';
import { TrackQuality } from './TrackQuality';

/** Protect angular divisions at coincidence (one millimetre). */
const MinimumRange_km = 1e-6;

/**
 * Where a source is thought to be and how well that is known. A look gives the centre and between looks the centre
 * coasts. Before a range is measured, angular position and rate live in a 1D bearing filter (`AxisError`).
 * Once ranged, position and velocity uncertainty evolve in a full world-frame 4x4 CV Schmidt-Kalman covariance
 * (`PlanarError`) so LOS rotations preserve cross-axis correlation and cannot rotate a range ellipse for free.
 */
export class MotionEstimate
{
    public readonly Offset: ContactOffset;
    private _time: number;
    private _own: IKinematics;
    private _pos: Vec2 = { x: 0, y: 0 };
    private _vel: Vec2 = { x: 0, y: 0 };
    /** Last observed covariance-shaped velocity error offset (frozen in silence so unseen thrust never steers the track). */
    private _velOffset: Vec2 = { x: 0, y: 0 };
    /** Direction from us and its rate, rad and rad/s. */
    private _angle = 0;
    private _rate = 0;
    /** Line of sight of the last look. */
    private _sight = 0;
    /** Line of sight when this contact first became ranged (anchors the world-frame mark direction). */
    private _birthSight = 0;
    /** Zero while only the direction is known, km. */
    private _distance = 0;
    /** The last measured separation stays fixed while the centre coasts. */
    private _lastRange_km = 0;
    /** Coincident ranging looks initialise depth together, even when the pass arrives in parts. */
    private _firstRange = -Infinity;
    private _bearing = new AxisError();
    private _planar = new PlanarError();
    private _started = false;
    private _ranged = false;
    /** Width of the direction at which it says nothing more, rad. */
    private _limit_rad = 0;
    private _bearingField_km = 0;
    /** Widest confirmed ranging cell (range resolution, full beamwidth, revisit) setting E_max(R). */
    private _cellRange_km = 0;
    private _cellBearing_rad = 0;
    private _cellRevisit_s = 0;
    /** Latest unknown per-axis acceleration allowance (km/s²), used in E_max(R) manoeuvre spread. */
    private _lastSigma = CmsTuning.Acceleration_kms2 * Math.SQRT1_2;
    /** Opening-cell birth envelope timing (s) and whether cross-range was opened by the first ranging fix. */
    private _birthSpan_s = 0;
    private _birthLeft_s = 0;
    private _birthAcross = false;
    /** True on the opening tick of a newly ranged cell so exact cell birth cannot self-exhaust before contraction begins. */
    private _justOpened = false;
    private readonly _model: eMotionNoiseModel;
    private readonly _qualityModel: eTrackQualityModel;

    /** The phase sets the direction of the mark throughout the contact's life. */
    public constructor(
        time: number,
        own: IKinematics,
        phase = 0,
        model: eMotionNoiseModel = CmsTuning.MotionModel,
        qualityModel: eTrackQualityModel = CmsTuning.QualityModel,
    )
    {
        this._time = time;
        this._own = own;
        this._model = model;
        this._qualityModel = qualityModel;
        this.Offset = new ContactOffset(phase);
    }

    public get MotionModel(): eMotionNoiseModel { return this._model; }
    public get QualityModel(): eTrackQualityModel { return this._qualityModel; }

    public get Own(): IKinematics { return this._own; }
    public get Velocity(): Vec2 { return this._vel; }
    /** Published estimated velocity including deterministic covariance-shaped error shrinking with P_vv^(1/2). */
    public get MarkVelocity(): Vec2
    {
        if (!this._distance) return { x: 0, y: 0 };
        return { x: this._vel.x + this._velOffset.x, y: this._vel.y + this._velOffset.y };
    }
    public get Ranged(): boolean { return this._ranged; }
    /** True while the opening-cell birth envelope is still contracting onto the first confirmed scan. */
    public get Contracting(): boolean { return this._birthLeft_s > 0; }
    public get Distance(): number { return this._distance; }
    public get Bearing(): number { return this._angle; }
    public get MarkBearing(): number { return this.Offset.Bearing(this._angle, this.ErrorBearing); }
    public get Mark(): Vec2 | null
    {
        if (!this._distance) return null;
        const delta = this._planar.MarkOffset(this.Offset.WorldDirection(this._birthSight), CmsTuning.ErrorSigmas);
        return { x: this._pos.x + delta.x, y: this._pos.y + delta.y };
    }
    public get Radial(): number
    {
        const { x, y } = fromAngle(this._angle);
        const v = this.MarkVelocity;
        return (v.x - this._own.vel.x) * x + (v.y - this._own.vel.y) * y;
    }

    public get ErrorAlong(): number { return this._distance ? this._planar.Ellipse(this._sight).Along : 0; }
    public get ErrorAcross(): number { return this._distance ? this._planar.Ellipse(this._sight).Across : 0; }
    public get ErrorAxis(): number { return this._distance ? this._planar.Ellipse(this._sight).Axis : this._sight; }
    public get ErrorBearing(): number
    {
        if (!this._distance) return Math.min(Math.PI, Math.sqrt(this._bearing.Position));
        const variance = this._planar.ProjectedPositionVariance(this._angle + Math.PI / 2);
        return Math.min(Math.PI, Math.sqrt(variance) / this._distance);
    }
    public get Error(): number { return this._distance ? Math.sqrt(this._planar.PositionVariance) : 0; }
    public get PositionVariance(): number { return this._distance ? this._planar.PositionVariance : 0; }
    public get RadialVariance(): number { return this._distance ? this._planar.ProjectedVelocityVariance(this._angle) : Infinity; }
    public get SpeedVariance(): number { return this._distance ? this._planar.SpeedVariance : Infinity; }
    public get AngularRateVariance(): number
    {
        if (!this._distance) return this._bearing.Speed;
        return this._planar.ProjectedVelocityVariance(this._angle + Math.PI / 2) / (this._distance * this._distance);
    }

    /** Observer-local worst usable RMS error E_max(R) from the widest confirmed ranging cell and 1-scan manoeuvre spread. */
    public get Worst_km(): number
    {
        if (!this._ranged) return 0;
        // Updates dynamically with every scan via _lastRange_km while remaining fixed during coasting flybys past R = 0.
        const range = this._lastRange_km > 0 ? this._lastRange_km : this._distance;
        if (!(range > 0)) return 0;
        if (!(this._cellBearing_rad > 0) && !(this._cellRange_km > 0)) return range;
        const arc = range * this._cellBearing_rad;
        // Per-axis sigma = A / sqrt(2) gives 2D RMS manoeuvre displacement over one revisit:
        // sqrt(2 * (0.5 * sigma * T^2)^2) = sqrt(0.5) * sigma * T^2 = 0.5 * A * T^2.
        const drift2 = 0.5 * (this._lastSigma * this._cellRevisit_s * this._cellRevisit_s) ** 2;
        const cell = Math.sqrt(this._cellRange_km * this._cellRange_km + arc * arc + drift2);
        return cell > 0 ? Math.min(range, cell) : range;
    }

    /** Nothing useful is left of the place, or of the direction where there is no place. */
    public get Exhausted(): boolean
    {
        return this._ranged ? !this._justOpened && this.Error >= this.Worst_km : this.Quality === 0;
    }
    public get Quality(): number
    {
        if (!this._started) return 0;
        const worst = this.Worst_km;
        if (this._qualityModel === eTrackQualityModel.LogHypot)
        {
            const bearing = TrackQuality.Bearing(this.ErrorBearing, this._limit_rad);
            return this._ranged ? TrackQuality.Point(this.Error, worst, bearing) : bearing;
        }
        const ellipse = this._ranged ? this._planar.Ellipse(this._sight) : null;
        return TrackQuality.Evaluate({
            Ranged: this._ranged,
            Error_km: this.Error,
            ErrorAlong_km: ellipse?.Along ?? 0,
            ErrorAcross_km: ellipse?.Across ?? 0,
            Worst_km: worst,
            Bearing_rad: this.ErrorBearing,
            BearingLimit_rad: this._limit_rad,
        }, this._qualityModel);
    }

    /** The centre coasts at its last speed. The thrust nobody saw, `sigma` km/s² per axis, widens the error. */
    public Advance(time: number, own: IKinematics, sigma: number, holds?: ReadonlyMap<unknown, SensorHistory>): void
    {
        const h = time - this._time;
        const rx0 = this._pos.x - this._own.pos.x;
        const ry0 = this._pos.y - this._own.pos.y;
        this._time = time;
        this._own = own;
        this._lastSigma = sigma;
        if (!(h > 0) || !this._started) return;
        this._justOpened = false;
        if (!this._distance)
        {
            this._angle = wrapAngle(this._angle + this._rate * h);
            const sigmaAlpha = MotionNoise.AngularSigma(sigma, this._bearingField_km);
            if (this._model === eMotionNoiseModel.CwnaRevisit)
            {
                const period = MotionNoise.EffectiveRevisit(holds, false);
                if (period !== null) this._bearing.Predict(h, sigmaAlpha * sigmaAlpha * period);
                else this._bearing.PredictConsider(h, sigmaAlpha);
            }
            else this._bearing.PredictConsider(h, sigmaAlpha);
            return;
        }
        this._pos = { x: this._pos.x + this._vel.x * h, y: this._pos.y + this._vel.y * h };
        this.Locate();
        this.Predict(h, sigma, rx0, ry0, holds);
        if (this._birthLeft_s > 0)
        {
            this._birthLeft_s = Math.max(0, this._birthLeft_s - h);
            this._planar.SetEnvelopeWeight(this._birthSpan_s > 0 ? this._birthLeft_s / this._birthSpan_s : 0);
        }
    }

    /** Apply a sweep at the midpoint of each fraction. Only the covariance needs those substeps.
     * Each exposure ends at its own boundary, even on a long step into silence. */
    private Predict(h: number, sigma: number, rx0: number, ry0: number, holds?: ReadonlyMap<unknown, SensorHistory>): void
    {
        const total = h;
        const rx1 = this._pos.x - this._own.pos.x;
        const ry1 = this._pos.y - this._own.pos.y;
        while (holds && h > 0)
        {
            let left = Infinity;
            for (const hold of holds.values()) if (hold.Left > 0) left = Math.min(left, hold.Left);
            if (left === Infinity) break;
            const step = Math.min(h, left);
            const u = 1 - (h - step / 2) / total;
            const rx = rx0 + (rx1 - rx0) * u;
            const ry = ry0 + (ry1 - ry0) * u;
            const distance = Math.max(MinimumRange_km, Math.hypot(rx, ry));
            const sight = Math.atan2(ry, rx);
            this.PredictPlanar(step / 2, sigma, sight, holds);
            for (const hold of holds.values()) if (hold.Left > 0) this.Refine(hold, hold.Spend(step), distance, undefined, sight);
            this.PredictPlanar(step / 2, sigma, sight, holds);
            h -= step;
        }
        if (h > 0) this.PredictPlanar(h, sigma, this._angle, holds);
    }

    private PredictPlanar(step: number, sigma: number, sight: number, holds?: ReadonlyMap<unknown, SensorHistory>): void
    {
        if (this._model !== eMotionNoiseModel.CwnaRevisit)
        {
            this._planar.PredictConsider(step, sigma);
            return;
        }
        const tAlong = MotionNoise.EffectiveRevisit(holds, true);
        const tAcross = MotionNoise.EffectiveRevisit(holds, false);
        if (tAlong === null && tAcross === null)
        {
            this._planar.PredictConsider(step, sigma);
            return;
        }
        const s2 = sigma * sigma;
        const qAcross = tAcross !== null ? s2 * tAcross : 0;
        const qAlong = tAlong !== null ? s2 * tAlong : 0;
        this._planar.PredictAnisotropic(step, sight, qAlong, qAcross, tAlong === null ? sigma : 0);
    }

    /** Follow own ship without moving or re-dating a lost estimate. */
    public Freeze(own: IKinematics): void { this._own = own; }

    /** Take the looks of this pass. Only channels admitted by `accept` (by default `Opened`) feed the estimate. */
    public Observe(
        holds: ReadonlyMap<unknown, SensorHistory>,
        sigma = this._lastSigma,
        accept: (hold: SensorHistory) => boolean = hold => hold.Opened,
    ): void
    {
        this._lastSigma = sigma;
        let ranging: SensorHistory | undefined, pointing: SensorHistory | undefined;
        let tentativeField = 0;
        let hasDoppler = false;
        for (const hold of holds.values())
        {
            if (!hold.Hit || !accept(hold)) continue;
            if (!this._distance && !this._bearing.Started) this._bearing.Open(hold.DifferenceVariance(hold.Precision!.Bearing));
            if (!hold.Ranges)
            {
                pointing = hold;
                const cell = hold.Hit.Cell;
                const field = cell.BearingField_km ?? 0;
                // A tentative frame helps measure the angle. Only a confirmed receiver extends the coast.
                if (hold.Held)
                {
                    this._bearingField_km = this._limit_rad ? Math.max(this._bearingField_km, field) : field;
                    this._limit_rad = Math.max(this._limit_rad, cell.BearingLimit_rad ?? cell.Bearing_rad);
                }
                else tentativeField = Math.max(tentativeField, field);
            }
            else
            {
                hasDoppler ||= Number.isFinite(hold.Precision!.Radial);
                const cell = hold.Hit.Cell;
                const at = hold.Precision!;
                // Quadrature with sensor calibration floor ensures E_max(R) strictly exceeds the calibration floor.
                if (Number.isFinite(cell.Range_km))
                    this._cellRange_km = Math.max(this._cellRange_km, Math.hypot(cell.Range_km, Math.sqrt(Math.max(0, at.RangeOwn))));
                if (Number.isFinite(cell.Bearing_rad))
                    this._cellBearing_rad = Math.max(this._cellBearing_rad, Math.hypot(cell.Bearing_rad, Math.sqrt(Math.max(0, at.BearingOwn))));
                if (Number.isFinite(cell.Revisit_s)) this._cellRevisit_s = Math.max(this._cellRevisit_s, cell.Revisit_s);
                if (!ranging || hold.RangeVariance < ranging.RangeVariance) ranging = hold;
            }
        }
        const best = ranging ?? pointing;
        if (!best) return;
        const hadAcross = this._planar.AcrossStarted || this._bearing.Started;
        const hadAlong = this._planar.AlongStarted;
        this.Place(best.Hit!);
        if (pointing && !this._limit_rad) this._bearingField_km = tentativeField;
        this._started = true;
        if (!ranging) return;
        if (!hasDoppler)
            this._planar.OpenAlong(ranging.DifferenceVariance(ranging.Precision!.Range), this._sight);
        if (!hadAcross)
            this._planar.OpenAcross(ranging.DifferenceVariance(ranging.Precision!.Bearing * this._distance * this._distance), this._sight);
        this._lastRange_km = this._distance;
        if (!hadAlong || this._time === this._firstRange)
        {
            // Birth envelope starts strictly on E_max(R) (TQ === 0 in ACQ) and contracts linearly in sigma
            // over the opening scan revisit without contaminating the underlying diffuse-prior Kalman filter.
            if (!hadAlong)
            {
                this._birthAcross = !hadAcross;
                this._birthSpan_s = this._birthLeft_s = Math.max(0, ranging.Period);
                this._justOpened = this._birthSpan_s > 0;
            }
            if (this._birthSpan_s > 0)
            {
                const dR = this._cellRange_km;
                const arc = this._distance * this._cellBearing_rad;
                const driftAxis = 0.5 * sigma * this._cellRevisit_s * this._cellRevisit_s;
                let alongVar = dR * dR + driftAxis * driftAxis;
                let acrossVar = arc * arc + driftAxis * driftAxis;
                const rawVar = alongVar + acrossVar;
                const limitVar = this._distance * this._distance;
                if (rawVar > limitVar && rawVar > 0)
                {
                    const clamp = limitVar / rawVar;
                    alongVar *= clamp;
                    acrossVar *= clamp;
                }
                const weight = this._birthLeft_s / this._birthSpan_s;
                this._planar.SetEnvelope(this._sight, alongVar, this._birthAcross ? acrossVar : 0, weight);
            }
        }
    }

    /** A passive receiver has integrated its own frame. A ranging sweep also carries information between visits. */
    public Apply(hold: SensorHistory, sigma: number): void
    {
        const at = hold.Precision!;
        if (!hold.Ranges || this._time === this._firstRange)
        {
            this.Refine(hold, hold.Share * at.Fresh);
            return;
        }
        const frame = MotionNoise.Exposure(at, hold.Period, hold.Share, this._distance, sigma, this._model);
        const scale = this._distance ** 2;
        const floor = at.RangeOwn + scale * at.BearingOwn;
        const share = hold.Share * frame.Fresh;
        const look = floor + (at.Range + scale * at.Bearing) / share;
        const variance = this.PositionVariance;
        // Mix forecast P and posterior PR/(P+R) just far enough to reach R. With no unseen thrust
        // there is no phase uncertainty from manoeuvres and the whole look counts at reception.
        const now = sigma === 0 ? 1 : variance > look ? 1 - (look / variance) ** 2 : 0;
        hold.Credit(frame, 1 - now);
        if (now > 0) this.Refine(hold, share, this._distance, now);
    }

    /** Count the share n of one look. */
    private Refine(hold: SensorHistory, n: number, distance = this._distance, immediate?: number, sight = this._sight): void
    {
        const frame = hold.Exposure;
        if (!frame || !(n > 0)) return;
        // A recentred position is fresh. Its rate still represents motion over the revisit.
        const at = immediate === undefined ? frame : hold.Precision!;
        const phase = immediate ?? 1;
        if (!this._distance)
        {
            this._bearing.Fix(at.Bearing / n, at.BearingOwn, hold.Channel, phase);
            if (this._model === eMotionNoiseModel.DwnaRenewal) this._bearing.Renew(-Math.expm1(-n * phase));
            return;
        }
        const scale = distance * distance;
        this._planar.FixBearing(sight, at.Bearing * scale / n, at.BearingOwn * scale, hold.Channel, phase);
        if (!hold.Ranges)
        {
            if (this._model === eMotionNoiseModel.DwnaRenewal) this._planar.Renew(sight + Math.PI / 2, -Math.expm1(-n * phase));
            return;
        }
        this._planar.FixRange(sight, at.Range / n, at.RangeOwn, hold.Channel, phase);
        if (frame.Radial < Infinity)
        {
            const { x: ux, y: uy } = fromAngle(sight);
            const angularRate = (ux * (this._vel.y - this._own.vel.y) - uy * (this._vel.x - this._own.vel.x)) / distance;
            this._planar.FixRate(sight, frame.Radial / n, phase, true, angularRate);
        }
        if (frame.Projection) this._planar.FixRate(frame.Projection.Angle, frame.Projection.Variance / n, phase, false);
        if (this._model === eMotionNoiseModel.DwnaRenewal)
        {
            const reset = -Math.expm1(-n * phase);
            this._planar.Renew(sight + Math.PI / 2, reset);
            this._planar.Renew(sight, reset);
        }
        this._velOffset = this._planar.VelocityOffset(
            this.Offset.WorldDirection(this._birthSight), CmsTuning.VelocityErrorSigmas,
        );
    }

    /** Move the centre to where the look saw the source. */
    private Place(look: IObservation): void
    {
        const { Centre: centre } = look, motion = centre?.Motion, own = this._own;
        const angle = centre?.Bearing ?? look.Bearing;
        this._angle = this._sight = angle;
        const u = fromAngle(angle);
        const range = look.Range_km === null ? null
            : Math.max(MinimumRange_km, motion ? Math.hypot(motion.pos.x - own.pos.x, motion.pos.y - own.pos.y) : look.Range_km);
        if (range !== null)
        {
            if (!this._distance)
            {
                this._birthSight = angle;
                this._firstRange = this._time;
                this._planar = PlanarError.FromBearing(this._bearing, angle, range);
                this._bearing = new AxisError();
            }
            this._distance = range;
            this._pos = { x: own.pos.x + u.x * range, y: own.pos.y + u.y * range };
            const radial = centre?.Radial ?? look.Radial;
            if (motion) this._vel = { ...motion.vel };
            else if (radial !== null) this.Steer(u, radial + own.vel.x * u.x + own.vel.y * u.y);
        }
        else if (this._distance)
        {
            // A bearing moves the point round us and corrects its speed across the line, nothing along it.
            this._pos = { x: own.pos.x + u.x * this._distance, y: own.pos.y + u.y * this._distance };
        }
        if (motion)
        {
            const x = motion.pos.x - own.pos.x, y = motion.pos.y - own.pos.y;
            this._rate = (x * (motion.vel.y - own.vel.y) - y * (motion.vel.x - own.vel.x)) / Math.max(MinimumRange_km ** 2, x * x + y * y);
            // A direction measures angular motion. Convert it with our own depth, even on a deceptive range.
            if (range === null && this._distance)
                this.Steer({ x: -u.y, y: u.x }, own.vel.y * u.x - own.vel.x * u.y + this._distance * this._rate);
        }
    }

    /** Give the velocity the component `speed` along the unit vector `u`. */
    private Steer(u: Vec2, speed: number): void
    {
        const change = speed - (this._vel.x * u.x + this._vel.y * u.y);
        this._vel = { x: this._vel.x + u.x * change, y: this._vel.y + u.y * change };
    }

    private Locate(): void
    {
        const x = this._pos.x - this._own.pos.x, y = this._pos.y - this._own.pos.y;
        this._distance = Math.max(MinimumRange_km, Math.hypot(x, y));
        this._angle = Math.atan2(y, x);
    }

    /** A set that ranges holds the source: the bearing becomes a point. */
    public Resolve(): void
    {
        if (this._distance) this._ranged = true;
    }

    /** The source's own word: exact when it was sent. */
    public Report(report: ICooperativeReport, sigma: number, time = this._time): void
    {
        this._pos = { ...report.Pos };
        this._vel = { ...report.Vel };
        this._velOffset = { x: 0, y: 0 };
        this._bearing.Exact();
        this._planar.Exact();
        this.Locate();
        this._sight = this._birthSight = this._angle;
        this._started = this._ranged = true;
        this._lastRange_km = this._distance;
        this._birthSpan_s = this._birthLeft_s = 0;
        this._birthAcross = this._justOpened = false;
        this._time = report.Time;
        this.Advance(time, this._own, sigma);
        this._sight = this._angle;
    }

    /** The range is gone, the direction stays. */
    public ForgetRange(): void
    {
        const { x, y } = fromAngle(this._angle);
        this._rate = (x * (this._vel.y - this._own.vel.y) - y * (this._vel.x - this._own.vel.x)) / this._distance;
        this._bearing = this._planar.ToBearing(this._angle, this._distance);
        this._planar = new PlanarError();
        this._distance = this._lastRange_km = 0;
        this._cellRange_km = this._cellBearing_rad = this._cellRevisit_s = 0;
        this._birthSpan_s = this._birthLeft_s = 0;
        this._birthAcross = this._justOpened = false;
        this._ranged = false;
        this._pos = { x: 0, y: 0 };
        this._vel = { x: 0, y: 0 };
        this._velOffset = { x: 0, y: 0 };
    }

    /** Begin again after a loss. */
    public Resume(time: number): void
    {
        this._time = time;
        this._bearing = new AxisError();
        this._planar = new PlanarError();
        this._velOffset = { x: 0, y: 0 };
        this._distance = this._lastRange_km = this._limit_rad = this._bearingField_km = 0;
        this._cellRange_km = this._cellBearing_rad = this._cellRevisit_s = 0;
        this._birthSpan_s = this._birthLeft_s = 0;
        this._birthAcross = this._justOpened = false;
        this._started = this._ranged = false;
    }

    public Clone(): MotionEstimate
    {
        const copy = new MotionEstimate(this._time, this._own, this.Offset.Phase, this._model, this._qualityModel);
        copy._pos = { x: this._pos.x, y: this._pos.y };
        copy._vel = { x: this._vel.x, y: this._vel.y };
        copy._velOffset = { x: this._velOffset.x, y: this._velOffset.y };
        copy._angle = this._angle;
        copy._rate = this._rate;
        copy._sight = this._sight;
        copy._birthSight = this._birthSight;
        copy._distance = this._distance;
        copy._lastRange_km = this._lastRange_km;
        copy._firstRange = this._firstRange;
        copy._bearing = this._bearing.Clone();
        copy._planar = this._planar.Clone();
        copy._started = this._started;
        copy._ranged = this._ranged;
        copy._limit_rad = this._limit_rad;
        copy._bearingField_km = this._bearingField_km;
        copy._cellRange_km = this._cellRange_km;
        copy._cellBearing_rad = this._cellBearing_rad;
        copy._cellRevisit_s = this._cellRevisit_s;
        copy._lastSigma = this._lastSigma;
        copy._birthSpan_s = this._birthSpan_s;
        copy._birthLeft_s = this._birthLeft_s;
        copy._birthAcross = this._birthAcross;
        copy._justOpened = this._justOpened;
        return copy;
    }
}
