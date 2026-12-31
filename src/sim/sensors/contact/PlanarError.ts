import { wrapAngle, type Vec2 } from '../../vec';
import { eObservationChannel } from '../enums';
import { AxisError, type IBias } from './AxisError';

/** Axis-aligned principal components of a 2D position covariance ellipse. */
export interface IErrorEllipse
{
    readonly Axis: number;
    readonly Along: number;
    readonly Across: number;
}

const ChannelIndex: Record<eObservationChannel, number> = {
    [eObservationChannel.Infrared]: 0,
    [eObservationChannel.Esm]: 1,
    [eObservationChannel.Passive]: 2,
    [eObservationChannel.Search]: 3,
    [eObservationChannel.FireControl]: 4,
};

const ChannelByIndex: readonly eObservationChannel[] = [
    eObservationChannel.Infrared,
    eObservationChannel.Esm,
    eObservationChannel.Passive,
    eObservationChannel.Search,
    eObservationChannel.FireControl,
];

/** Compact integer bias key separating independent range and bearing calibration tolerances per channel. */
const RangeBiasKey = (channel: eObservationChannel): number => ChannelIndex[channel] * 2;
const BearingBiasKey = (channel: eObservationChannel): number => ChannelIndex[channel] * 2 + 1;

/**
 * World-frame 4x4 constant-velocity Schmidt-Kalman consider covariance for a ranged contact:
 * state error X = [px, py, vx, vy] in world km and km/s.
 *
 * Stores the reducible covariance P_free separately from per-channel range/bearing calibration
 * bias vectors d_i and isotropic consider-acceleration vectors c_x, c_y so total covariance
 * P = P_free + Σ d_i d_i^T + c_x c_x^T + c_y c_y^T is strictly positive semi-definite,
 * rotation-invariant, step-size invariant across LOS turns and subdivisions, and supports
 * DWNA renewal, persistent acceleration and anisotropic revisit-scaled CWNA.
 */
export class PlanarError
{
    private readonly _free = new Float64Array(16);
    private readonly _biases = new Map<number, Float64Array>();
    /** Cross-covariance of state error [px, py, vx, vy] with unit-variance world consider acceleration ξ_x, ξ_y. */
    private readonly _accX = new Float64Array(4);
    private readonly _accY = new Float64Array(4);
    /** Optional opening-cell envelope decaying linearly in sigma (w: 1 -> 0) over the first scan revisit. */
    private _envelope: { Sight: number; AlongTarget: number; AcrossTarget: number; Weight: number } | null = null;
    private _originAngle = 0;
    private _alongPos = false;
    private _acrossPos = false;
    private _alongVel = false;
    private _acrossVel = false;
    private _alongProvisional = false;
    private _acrossProvisional = false;

    public get Started(): boolean { return this._alongPos || this._acrossPos; }
    public get AlongStarted(): boolean { return this._alongPos; }
    public get AcrossStarted(): boolean { return this._acrossPos; }

    /** Lift an angular 1D bearing history into world 4x4 coordinates along the transverse axis at `range`. */
    public static FromBearing(bearing: AxisError, angle: number, range: number): PlanarError
    {
        const planar = new PlanarError();
        planar._originAngle = angle;
        const nx = -Math.sin(angle), ny = Math.cos(angle);
        const r2 = range * range;
        if (bearing.Started)
        {
            planar._acrossPos = true;
            planar.AddOuterPos(nx, ny, bearing.FreePosition * r2);
            if (Number.isFinite(bearing.FreeSpeed))
            {
                planar._acrossVel = true;
                planar._acrossProvisional = bearing.Provisional;
                planar.AddOuterDrift(nx, ny, bearing.FreeDrift * r2);
                planar.AddOuterVel(nx, ny, bearing.FreeSpeed * r2);
            }
            const ap = bearing.AccPosition * range;
            const av = bearing.AccSpeed * range;
            if (ap !== 0 || av !== 0)
            {
                // ξ_θ = nx * ξ_x + ny * ξ_y preserves c_x c_x^T + c_y c_y^T = c_n c_n^T identically.
                planar._accX[0] = nx * ap * nx;
                planar._accX[1] = nx * ap * ny;
                planar._accX[2] = nx * av * nx;
                planar._accX[3] = nx * av * ny;
                planar._accY[0] = ny * ap * nx;
                planar._accY[1] = ny * ap * ny;
                planar._accY[2] = ny * av * nx;
                planar._accY[3] = ny * av * ny;
            }
            for (const [channel, bias] of bearing.Biases)
            {
                const p = bias.Position * range, v = bias.Speed * range;
                planar._biases.set(BearingBiasKey(channel), new Float64Array([p * nx, p * ny, v * nx, v * ny]));
            }
        }
        else if (Number.isFinite(bearing.FreeSpeed))
        {
            planar._acrossVel = true;
            planar._acrossProvisional = true;
            planar.AddOuterVel(nx, ny, bearing.FreeSpeed * r2);
        }
        return planar;
    }

    /** Project the current transverse slice back into a 1D angular AxisError when range is forgotten. */
    public ToBearing(angle: number, distance: number): AxisError
    {
        const ux = Math.cos(angle), uy = Math.sin(angle);
        const nx = -uy, ny = ux;
        const inv = distance > 0 ? 1 / distance : 1;
        const inv2 = inv * inv;
        const f = this._free;
        const freeP = (nx * (f[0] * nx + f[1] * ny) + ny * (f[4] * nx + f[5] * ny)) * inv2;
        const freeD = (nx * (f[2] * nx + f[3] * ny) + ny * (f[6] * nx + f[7] * ny)) * inv2;
        const freeV = this._acrossVel
            ? (nx * (f[10] * nx + f[11] * ny) + ny * (f[14] * nx + f[15] * ny)) * inv2 : Infinity;
        const biases = new Map<eObservationChannel, IBias>();
        // Fold range biases and radial-acceleration leakage into reducible angular variance,
        // and preserve each channel's bearing alignment bias and transverse acceleration consider term.
        let extraP = 0, extraD = 0, extraV = 0;
        const axp = (nx * this._accX[0] + ny * this._accX[1]) * inv;
        const axv = (nx * this._accX[2] + ny * this._accX[3]) * inv;
        const ayp = (nx * this._accY[0] + ny * this._accY[1]) * inv;
        const ayv = (nx * this._accY[2] + ny * this._accY[3]) * inv;
        const accP = nx * axp + ny * ayp;
        const accV = nx * axv + ny * ayv;
        const leakP = ux * axp + uy * ayp;
        const leakV = ux * axv + uy * ayv;
        extraP += leakP * leakP;
        extraD += leakP * leakV;
        extraV += leakV * leakV;
        for (const [key, d] of this._biases)
        {
            const bp = (nx * d[0] + ny * d[1]) * inv;
            const bv = (nx * d[2] + ny * d[3]) * inv;
            if ((key & 1) === 1) biases.set(ChannelByIndex[key >> 1], { Position: bp, Speed: bv });
            else
            {
                extraP += bp * bp;
                extraD += bp * bv;
                extraV += bv * bv;
            }
        }
        return AxisError.FromComponents(
            freeP + extraP, freeD + extraD, Number.isFinite(freeV) ? freeV + extraV : Infinity, biases, accP, accV,
        );
    }

    /** Exact world-frame isotropic CWNA prediction over h seconds: P' = F P F^T + Q(h, q). */
    public Predict(h: number, q: number): void
    {
        if (!this.Started) return;
        this.PropagateFree(h);
        if (q > 0)
        {
            const f = this._free;
            const qpp = q * h * h * h / 3;
            const qpv = q * h * h / 2;
            const qvv = q * h;
            f[0] += qpp;
            f[5] += qpp;
            f[2] = f[8] = f[2] + qpv;
            f[7] = f[13] = f[7] + qpv;
            f[10] += qvv;
            f[15] += qvv;
        }
        this.PropagateConsider(h, 0);
    }

    /**
     * Exact zero-Q Schmidt-Kalman prediction under isotropic world consider acceleration of deviation `sigma` (km/s²).
     * Strictly invariant to step subdivision (F(h2)(F(h1)c + G(h1)) + G(h2) = F(h1+h2)c + G(h1+h2)).
     */
    public PredictConsider(h: number, sigma: number): void
    {
        if (!this.Started) return;
        this.PropagateFree(h);
        this.PropagateConsider(h, sigma);
    }

    /**
     * Anisotropic world-frame CWNA prediction along/across `sight` (CwnaRevisit).
     * When `sigmaAlong > 0` (radial axis unsupported in PSV while bearing holds), radial propagates via
     * consider acceleration while transverse uses continuous white-noise intensity `qAcross`.
     */
    public PredictAnisotropic(h: number, sight: number, qAlong: number, qAcross: number, sigmaAlong = 0): void
    {
        if (!this.Started) return;
        this.PropagateFree(h);
        const ux = Math.cos(sight), uy = Math.sin(sight);
        const nx = -uy, ny = ux;
        const h3 = h * h * h / 3;
        const h2 = h * h / 2;
        if (qAlong > 0)
        {
            this.AddOuterPos(ux, uy, qAlong * h3);
            this.AddOuterDrift(ux, uy, qAlong * h2);
            this.AddOuterVel(ux, uy, qAlong * h);
        }
        if (qAcross > 0)
        {
            this.AddOuterPos(nx, ny, qAcross * h3);
            this.AddOuterDrift(nx, ny, qAcross * h2);
            this.AddOuterVel(nx, ny, qAcross * h);
        }
        this.PropagateConsider(h, 0);
        if (sigmaAlong > 0)
        {
            // Project consider acceleration strictly along the silent radial direction u.
            const gP = sigmaAlong * h2;
            const gV = sigmaAlong * h;
            this._accX[0] += ux * gP * ux;
            this._accX[1] += ux * gP * uy;
            this._accX[2] += ux * gV * ux;
            this._accX[3] += ux * gV * uy;
            this._accY[0] += uy * gP * ux;
            this._accY[1] += uy * gP * uy;
            this._accY[2] += uy * gV * ux;
            this._accY[3] += uy * gV * uy;
        }
    }

    /**
     * DWNA renewal along unit direction `axisAngle`: decay correlation with the acceleration component along
     * e = (cos a, sin a) by `reset` in [0, 1] while transferring (1 - (1 - reset)^2) c_e c_e^T into P_free
     * so total covariance P_total stays strictly unchanged and PSD.
     */
    public Renew(axisAngle: number, reset: number): void
    {
        if (!this.Started) return;
        const r = Math.max(0, Math.min(1, reset));
        if (!(r > 0)) return;
        const ex = Math.cos(axisAngle), ey = Math.sin(axisAngle);
        const c0 = ex * this._accX[0] + ey * this._accY[0];
        const c1 = ex * this._accX[1] + ey * this._accY[1];
        const c2 = ex * this._accX[2] + ey * this._accY[2];
        const c3 = ex * this._accX[3] + ey * this._accY[3];
        if (c0 === 0 && c1 === 0 && c2 === 0 && c3 === 0) return;
        const moved = r * (2 - r);
        const c = [c0, c1, c2, c3];
        const f = this._free;
        for (let i = 0; i < 4; i++)
        {
            const ci = c[i];
            for (let j = i; j < 4; j++)
            {
                const add = moved * ci * c[j];
                f[i * 4 + j] += add;
                if (i !== j) f[j * 4 + i] += add;
            }
        }
        const rx = r * ex, ry = r * ey;
        this._accX[0] -= rx * c0;
        this._accX[1] -= rx * c1;
        this._accX[2] -= rx * c2;
        this._accX[3] -= rx * c3;
        this._accY[0] -= ry * c0;
        this._accY[1] -= ry * c1;
        this._accY[2] -= ry * c2;
        this._accY[3] -= ry * c3;
    }

    /**
     * Attach or update the opening-cell birth envelope (`AlongTarget`, `AcrossTarget` in km²) along `sight`.
     * Read-only on position projections (`PositionVariance`, `Ellipse`, `MarkOffset`); never alters the
     * underlying 4x4 Schmidt-Kalman covariance, calibration biases or multi-receiver fusion invariance.
     */
    public SetEnvelope(sight: number, alongTarget_km2: number, acrossTarget_km2: number, weight: number): void
    {
        if (!(weight > 0) || (!(alongTarget_km2 > 0) && !(acrossTarget_km2 > 0)))
        {
            this._envelope = null;
            return;
        }
        this._envelope = { Sight: sight, AlongTarget: Math.max(0, alongTarget_km2), AcrossTarget: Math.max(0, acrossTarget_km2), Weight: Math.min(1, weight) };
    }

    /** Update only the linear decay weight `w in [0, 1]` of an active birth envelope. */
    public SetEnvelopeWeight(weight: number): void
    {
        if (!this._envelope) return;
        if (!(weight > 0)) this._envelope = null;
        else this._envelope.Weight = Math.min(1, weight);
    }

    /** Compute the 2x2 position covariance (xx, xy, yy), including any active opening-cell birth envelope. */
    private PositionBlock(): { xx: number; xy: number; yy: number }
    {
        let xx = this._free[0] + this._accX[0] * this._accX[0] + this._accY[0] * this._accY[0];
        let xy = this._free[1] + this._accX[0] * this._accX[1] + this._accY[0] * this._accY[1];
        let yy = this._free[5] + this._accX[1] * this._accX[1] + this._accY[1] * this._accY[1];
        for (const d of this._biases.values())
        {
            xx += d[0] * d[0];
            xy += d[0] * d[1];
            yy += d[1] * d[1];
        }
        const env = this._envelope;
        if (env && env.Weight > 0)
        {
            const ux = Math.cos(env.Sight), uy = Math.sin(env.Sight);
            const nx = -uy, ny = ux;
            const w2 = env.Weight * env.Weight;
            if (env.AlongTarget > 0)
            {
                const kAlong = ux * (xx * ux + xy * uy) + uy * (xy * ux + yy * uy);
                const ex = Math.max(0, env.AlongTarget - kAlong) * w2;
                xx += ex * ux * ux;
                xy += ex * ux * uy;
                yy += ex * uy * uy;
            }
            if (env.AcrossTarget > 0)
            {
                const kAcross = nx * (xx * nx + xy * ny) + ny * (xy * nx + yy * ny);
                const ex = Math.max(0, env.AcrossTarget - kAcross) * w2;
                xx += ex * nx * nx;
                xy += ex * nx * ny;
                yy += ex * ny * ny;
            }
        }
        return { xx: Math.max(0, xx), xy, yy: Math.max(0, yy) };
    }

    /** Set initial radial speed scale at the opening ranging epoch without adding a second plot. */
    public OpenAlong(variance: number, angle: number): void
    {
        if (this._alongPos) return;
        const ux = Math.cos(angle), uy = Math.sin(angle);
        if (!this._alongVel)
        {
            this._originAngle = angle;
            this.AddOuterVel(ux, uy, variance);
            this._alongVel = true;
            this._alongProvisional = true;
        }
        else if (this._alongProvisional)
        {
            const current = this.FreeVelocityAlong(ux, uy);
            if (variance < current) this.AddOuterVel(ux, uy, variance - current);
        }
    }

    /** Set initial transverse speed scale when opening directly on a ranged look. */
    public OpenAcross(variance: number, angle: number): void
    {
        if (this._acrossPos) return;
        const nx = -Math.sin(angle), ny = Math.cos(angle);
        if (!this._acrossVel)
        {
            this._originAngle = angle;
            this.AddOuterVel(nx, ny, variance);
            this._acrossVel = true;
            this._acrossProvisional = true;
        }
        else if (this._acrossProvisional)
        {
            const current = this.FreeVelocityAlong(nx, ny);
            if (variance < current) this.AddOuterVel(nx, ny, variance - current);
        }
    }

    /** Apply a transverse (bearing) fix in km at angle `sight` and range `distance`. */
    public FixBearing(sight: number, noise_km2: number, own_km2: number, channel: eObservationChannel, phase = 1): void
    {
        const nx = -Math.sin(sight), ny = Math.cos(sight);
        const key = BearingBiasKey(channel);
        const offset = Math.sqrt(Math.max(0, own_km2));
        if (!this._acrossPos)
        {
            this._acrossPos = true;
            this.AddOuterPos(nx, ny, Math.max(0, noise_km2));
            if (offset > 0) this._biases.set(key, new Float64Array([offset * nx, offset * ny, 0, 0]));
            return;
        }
        this.UpdateScalar(nx, ny, 0, 0, noise_km2, offset, key, phase);
    }

    /** Apply a longitudinal (range) fix in km along `sight`. */
    public FixRange(sight: number, noise_km2: number, own_km2: number, channel: eObservationChannel, phase = 1): void
    {
        const ux = Math.cos(sight), uy = Math.sin(sight);
        const key = RangeBiasKey(channel);
        const offset = Math.sqrt(Math.max(0, own_km2));
        if (!this._alongPos)
        {
            this._alongPos = true;
            this.AddOuterPos(ux, uy, Math.max(0, noise_km2));
            if (offset > 0) this._biases.set(key, new Float64Array([offset * ux, offset * uy, 0, 0]));
            return;
        }
        this.UpdateScalar(ux, uy, 0, 0, noise_km2, offset, key, phase);
    }

    /**
     * Apply a direct radial Doppler or oblique velocity-projection measurement along `axisAngle`.
     * For monostatic Doppler, supply the relative angular rate `angularRate` (rad/s) so the exact
     * nonlinear Jacobian H = [angularRate * n(theta)^T, u(theta)^T] preserves rotational invariance
     * and prevents a radar from calibrating its own antenna boresight bias from crossing Doppler.
     */
    public FixRate(axisAngle: number, noise: number, phase = 1, direct = false, angularRate = 0): void
    {
        const ex = Math.cos(axisAngle), ey = Math.sin(axisAngle);
        const nx = -ey, ny = ex;
        const h0 = angularRate * nx, h1 = angularRate * ny;
        // A second packet of the opening epoch can carry the first actual Doppler and replace
        // the provisional range-difference radial rate scale cleanly.
        if (direct && this._alongProvisional)
        {
            const u0x = Math.cos(this._originAngle), u0y = Math.sin(this._originAngle);
            const current = this.FreeVelocityAlong(u0x, u0y);
            this.AddOuterVel(u0x, u0y, -current);
            this._alongVel = false;
            this._alongProvisional = false;
        }
        if (direct && !this._alongVel)
        {
            this._alongVel = true;
            this._alongProvisional = false;
            // Exact diffuse-prior (infinite prior radial velocity variance) limit of the scalar
            // Doppler update: k = [0, 0, ex, ey], initializing radial speed variance and coupling
            // bearing bias into radial velocity (-v_perp * sigma_theta * u) so range stays invariant.
            this.ApplyGain(h0, h1, ex, ey, 0, 0, ex, ey, Math.max(0, noise), 0, null, 1);
            return;
        }
        this._alongProvisional = false;
        this._acrossProvisional = false;
        this.UpdateScalar(h0, h1, ex, ey, noise, 0, null, phase);
    }

    /** Total position variance tr(P_pp) = p_xx + p_yy, km² (strictly rotation-invariant). */
    public get PositionVariance(): number
    {
        if (!this.Started) return Infinity;
        const { xx, yy } = this.PositionBlock();
        return Math.max(0, xx + yy);
    }

    /** Mean per-axis velocity variance tr(P_vv) / 2, (km/s)². */
    public get SpeedVariance(): number
    {
        if (!this._alongVel || !this._acrossVel) return Infinity;
        let total = this._free[10] + this._free[15]
            + this._accX[2] * this._accX[2] + this._accX[3] * this._accX[3]
            + this._accY[2] * this._accY[2] + this._accY[3] * this._accY[3];
        for (const d of this._biases.values()) total += d[2] * d[2] + d[3] * d[3];
        return Math.max(0, total / 2);
    }

    /** Position variance projected onto unit direction `angle`, km². */
    public ProjectedPositionVariance(angle: number): number
    {
        if (!this.Started) return Infinity;
        const ux = Math.cos(angle), uy = Math.sin(angle);
        const { xx, xy, yy } = this.PositionBlock();
        return Math.max(0, ux * (xx * ux + xy * uy) + uy * (xy * ux + yy * uy));
    }

    /** Velocity variance projected onto unit direction `angle`, (km/s)². */
    public ProjectedVelocityVariance(angle: number): number
    {
        if (!this._alongVel && !this._acrossVel) return Infinity;
        const ux = Math.cos(angle), uy = Math.sin(angle);
        const f = this._free;
        const vx = ux * this._accX[2] + uy * this._accX[3];
        const vy = ux * this._accY[2] + uy * this._accY[3];
        let total = ux * (f[10] * ux + f[11] * uy) + uy * (f[14] * ux + f[15] * uy) + vx * vx + vy * vy;
        for (const d of this._biases.values())
        {
            const proj = ux * d[2] + uy * d[3];
            total += proj * proj;
        }
        return Math.max(0, total);
    }

    /** Exact eigendecomposition of P_pp, with `Axis` chosen as the principal axis closest to `sight`. */
    public Ellipse(sight: number): IErrorEllipse
    {
        const { xx, xy, yy } = this.PositionBlock();
        const trace = Math.max(0, xx + yy);
        const diff = xx - yy;
        const rad = Math.hypot(diff, 2 * xy);
        const l1 = Math.max(0, 0.5 * (trace + rad));
        const l2 = Math.max(0, 0.5 * (trace - rad));
        if (rad <= 1e-12 * Math.max(1, trace))
            return { Axis: sight, Along: Math.sqrt(l1), Across: Math.sqrt(l2) };
        const e1 = 0.5 * Math.atan2(2 * xy, diff);
        const d1a = Math.abs(wrapAngle(e1 - sight));
        const d1b = Math.abs(wrapAngle(e1 + Math.PI - sight));
        const a1 = d1a <= d1b ? e1 : wrapAngle(e1 + Math.PI);
        const m1 = Math.min(d1a, d1b);
        const e2 = wrapAngle(e1 + Math.PI / 2);
        const d2a = Math.abs(wrapAngle(e2 - sight));
        const d2b = Math.abs(wrapAngle(e2 + Math.PI - sight));
        const a2 = d2a <= d2b ? e2 : wrapAngle(e2 + Math.PI);
        const m2 = Math.min(d2a, d2b);
        return m1 <= m2
            ? { Axis: a1, Along: Math.sqrt(l1), Across: Math.sqrt(l2) }
            : { Axis: a2, Along: Math.sqrt(l2), Across: Math.sqrt(l1) };
    }

    /**
     * Smooth world-frame mark offset `sigmas * P_pp^(1/2) * worldDir` using the unique symmetric PSD
     * 2x2 matrix square root. C-infinity smooth everywhere (zero eigenvector flips across circles)
     * and always lies strictly on the `sigmas`-sigma Mahalanobis ellipse.
     */
    public MarkOffset(worldDir: Vec2, sigmas: number): Vec2
    {
        const { xx, xy, yy } = this.PositionBlock();
        const det = Math.max(0, xx * yy - xy * xy);
        const s = Math.sqrt(det);
        const t = Math.sqrt(Math.max(0, xx + yy + 2 * s));
        if (!(t > 0)) return { x: 0, y: 0 };
        const scale = sigmas / t;
        return {
            x: scale * ((xx + s) * worldDir.x + xy * worldDir.y),
            y: scale * (xy * worldDir.x + (yy + s) * worldDir.y),
        };
    }

    /**
     * Smooth world-frame velocity offset `sigmas * P_vv^(1/2) * worldDir` using the unique symmetric PSD
     * 2x2 matrix square root (matching `MarkOffset`). Zero until both velocity components are finite.
     */
    public VelocityOffset(worldDir: Vec2, sigmas = 1): Vec2
    {
        if (!this._alongVel || !this._acrossVel) return { x: 0, y: 0 };
        let xx = this._free[10] + this._accX[2] * this._accX[2] + this._accY[2] * this._accY[2];
        let xy = this._free[11] + this._accX[2] * this._accX[3] + this._accY[2] * this._accY[3];
        let yy = this._free[15] + this._accX[3] * this._accX[3] + this._accY[3] * this._accY[3];
        for (const d of this._biases.values())
        {
            xx += d[2] * d[2];
            xy += d[2] * d[3];
            yy += d[3] * d[3];
        }
        const det = Math.max(0, xx * yy - xy * xy);
        const s = Math.sqrt(det);
        const t = Math.sqrt(Math.max(0, xx + yy + 2 * s));
        if (!(t > 0)) return { x: 0, y: 0 };
        const scale = sigmas / t;
        return {
            x: scale * ((xx + s) * worldDir.x + xy * worldDir.y),
            y: scale * (xy * worldDir.x + (yy + s) * worldDir.y),
        };
    }

    public Exact(): void
    {
        this._free.fill(0);
        this._accX.fill(0);
        this._accY.fill(0);
        this._biases.clear();
        this._envelope = null;
        this._alongPos = this._acrossPos = this._alongVel = this._acrossVel = true;
        this._alongProvisional = this._acrossProvisional = false;
    }

    public Clone(): PlanarError
    {
        const copy = new PlanarError();
        copy._free.set(this._free);
        copy._accX.set(this._accX);
        copy._accY.set(this._accY);
        for (const [key, d] of this._biases) copy._biases.set(key, d.slice());
        copy._envelope = this._envelope ? { ...this._envelope } : null;
        copy._originAngle = this._originAngle;
        copy._alongPos = this._alongPos;
        copy._acrossPos = this._acrossPos;
        copy._alongVel = this._alongVel;
        copy._acrossVel = this._acrossVel;
        copy._alongProvisional = this._alongProvisional;
        copy._acrossProvisional = this._acrossProvisional;
        return copy;
    }

    private PropagateFree(h: number): void
    {
        this._alongProvisional = false;
        this._acrossProvisional = false;
        const f = this._free;
        const h2 = h * h;
        const p00 = f[0], p01 = f[1], p11 = f[5];
        const c00 = f[2], c01 = f[3], c10 = f[6], c11 = f[7];
        const v00 = f[10], v01 = f[11], v11 = f[15];

        f[0] = p00 + 2 * h * c00 + h2 * v00;
        f[1] = f[4] = p01 + h * (c01 + c10) + h2 * v01;
        f[5] = p11 + 2 * h * c11 + h2 * v11;

        f[2] = f[8] = c00 + h * v00;
        f[3] = f[12] = c01 + h * v01;
        f[6] = f[9] = c10 + h * v01;
        f[7] = f[13] = c11 + h * v11;
    }

    private PropagateConsider(h: number, sigma: number): void
    {
        for (const d of this._biases.values())
        {
            d[0] += h * d[2];
            d[1] += h * d[3];
        }
        const half = 0.5 * h * h;
        this._accX[0] += h * this._accX[2] + sigma * half;
        this._accX[1] += h * this._accX[3];
        this._accX[2] += sigma * h;
        this._accY[0] += h * this._accY[2];
        this._accY[1] += h * this._accY[3] + sigma * half;
        this._accY[3] += sigma * h;
    }

    /**
     * Exact Joseph-form 4x4 Schmidt-Kalman consider update for scalar measurement
     * z = h^T X + s * beta_key + w, Var(w) = noise, mixed with prior by `phase`.
     * Clamps the scalar gain along h to [0, 1] so a changing calibration scale cannot cancel bias.
     */
    private UpdateScalar(h0: number, h1: number, h2: number, h3: number, noise: number, s: number, key: number | null, phase: number): void
    {
        // Build a = P_{-j} h directly from P_free, consider accelerations and all biases i != key (no subtraction).
        const f = this._free;
        let a0 = f[0] * h0 + f[1] * h1 + f[2] * h2 + f[3] * h3;
        let a1 = f[4] * h0 + f[5] * h1 + f[6] * h2 + f[7] * h3;
        let a2 = f[8] * h0 + f[9] * h1 + f[10] * h2 + f[11] * h3;
        let a3 = f[12] * h0 + f[13] * h1 + f[14] * h2 + f[15] * h3;
        const projX = h0 * this._accX[0] + h1 * this._accX[1] + h2 * this._accX[2] + h3 * this._accX[3];
        if (projX !== 0)
        {
            a0 += this._accX[0] * projX;
            a1 += this._accX[1] * projX;
            a2 += this._accX[2] * projX;
            a3 += this._accX[3] * projX;
        }
        const projY = h0 * this._accY[0] + h1 * this._accY[1] + h2 * this._accY[2] + h3 * this._accY[3];
        if (projY !== 0)
        {
            a0 += this._accY[0] * projY;
            a1 += this._accY[1] * projY;
            a2 += this._accY[2] * projY;
            a3 += this._accY[3] * projY;
        }
        for (const [bk, d] of this._biases)
        {
            if (bk === key) continue;
            const proj = h0 * d[0] + h1 * d[1] + h2 * d[2] + h3 * d[3];
            a0 += d[0] * proj;
            a1 += d[1] * proj;
            a2 += d[2] * proj;
            a3 += d[3] * proj;
        }
        let dj = key !== null ? this._biases.get(key) : undefined;
        if (key !== null && !dj && s > 0)
        {
            dj = new Float64Array(4);
            this._biases.set(key, dj);
        }
        const pmj = Math.max(0, h0 * a0 + h1 * a1 + h2 * a2 + h3 * a3);
        const c = dj ? h0 * dj[0] + h1 * dj[1] + h2 * dj[2] + h3 * dj[3] : 0;
        const innovation = pmj + (s - c) * (s - c) + noise;
        if (!(innovation > 0) || !Number.isFinite(innovation)) return;

        // Exact Schmidt-Kalman gain vector numerator x = P h - s d_j = a + (c - s) d_j.
        const diff = c - s;
        const x0 = a0 + (dj ? diff * dj[0] : 0);
        const x1 = a1 + (dj ? diff * dj[1] : 0);
        const x2 = a2 + (dj ? diff * dj[2] : 0);
        const x3 = a3 + (dj ? diff * dj[3] : 0);
        const hx = pmj + c * diff;
        const gRaw = hx / innovation;
        if (gRaw <= 0) return;

        // Clamp scalar gain along h to <= 1 so range closure cannot invert the receiver's own floor.
        const inv = gRaw <= 1 ? 1 / innovation : 1 / hx;
        this.ApplyGain(h0, h1, h2, h3, x0 * inv, x1 * inv, x2 * inv, x3 * inv, noise, s, key, phase);
    }

    /** Apply a Joseph-form 4x4 covariance and consider-vector update for an explicit gain vector `k`, mixed by `phase`. */
    private ApplyGain(
        h0: number, h1: number, h2: number, h3: number,
        k0: number, k1: number, k2: number, k3: number,
        noise: number, s: number, key: number | null, phase: number,
    ): void
    {
        const f = this._free;
        const hp0 = h0 * f[0] + h1 * f[4] + h2 * f[8] + h3 * f[12];
        const hp1 = h0 * f[1] + h1 * f[5] + h2 * f[9] + h3 * f[13];
        const hp2 = h0 * f[2] + h1 * f[6] + h2 * f[10] + h3 * f[14];
        const hp3 = h0 * f[3] + h1 * f[7] + h2 * f[11] + h3 * f[15];
        const hph = Math.max(0, h0 * hp0 + h1 * hp1 + h2 * hp2 + h3 * hp3);
        const qScale = hph + noise;
        const k = [k0, k1, k2, k3];
        const hp = [hp0, hp1, hp2, hp3];

        const w0 = 1 - phase;
        const w1 = phase;
        const mix = w0 * w1;
        for (let i = 0; i < 4; i++)
        {
            const ki = k[i], hpi = hp[i];
            for (let j = i; j < 4; j++)
            {
                const idx = i * 4 + j;
                const oldVal = f[idx];
                const post = oldVal - ki * hp[j] - hpi * k[j] + qScale * ki * k[j];
                const next = w0 * oldVal + w1 * post;
                f[idx] = f[j * 4 + i] = i === j ? Math.max(0, next) : next;
            }
        }

        // Update consider accelerations (s = 0) and every bias vector, folding mixture variance into P_free.
        this.UpdateConsiderVector(this._accX, h0, h1, h2, h3, k0, k1, k2, k3, 0, w1, mix);
        this.UpdateConsiderVector(this._accY, h0, h1, h2, h3, k0, k1, k2, k3, 0, w1, mix);
        for (const [bk, d] of this._biases)
            this.UpdateConsiderVector(d, h0, h1, h2, h3, k0, k1, k2, k3, bk === key ? s : 0, w1, mix);
    }

    private UpdateConsiderVector(
        d: Float64Array, h0: number, h1: number, h2: number, h3: number,
        k0: number, k1: number, k2: number, k3: number, s: number, w1: number, mix: number,
    ): void
    {
        const proj = h0 * d[0] + h1 * d[1] + h2 * d[2] + h3 * d[3];
        const res = s - proj;
        if (res === 0) return;
        const dp0 = k0 * res, dp1 = k1 * res, dp2 = k2 * res, dp3 = k3 * res;
        d[0] += w1 * dp0;
        d[1] += w1 * dp1;
        d[2] += w1 * dp2;
        d[3] += w1 * dp3;
        if (mix > 0)
        {
            const f = this._free;
            const dp = [dp0, dp1, dp2, dp3];
            for (let i = 0; i < 4; i++)
            {
                for (let j = i; j < 4; j++)
                {
                    const add = mix * dp[i] * dp[j];
                    f[i * 4 + j] += add;
                    if (i !== j) f[j * 4 + i] += add;
                }
            }
        }
    }

    private AddOuterPos(ux: number, uy: number, amount: number): void
    {
        const f = this._free;
        f[0] += amount * ux * ux;
        f[1] += amount * ux * uy;
        f[4] += amount * ux * uy;
        f[5] += amount * uy * uy;
    }

    private AddOuterDrift(ux: number, uy: number, amount: number): void
    {
        const f = this._free;
        const a = amount * ux * ux, b = amount * ux * uy, d = amount * uy * uy;
        f[2] += a; f[8] += a;
        f[3] += b; f[12] += b;
        f[6] += b; f[9] += b;
        f[7] += d; f[13] += d;
    }

    private AddOuterVel(ux: number, uy: number, amount: number): void
    {
        const f = this._free;
        f[10] += amount * ux * ux;
        f[11] += amount * ux * uy;
        f[14] += amount * ux * uy;
        f[15] += amount * uy * uy;
    }

    private FreeVelocityAlong(ux: number, uy: number): number
    {
        const f = this._free;
        return ux * (f[10] * ux + f[11] * uy) + uy * (f[14] * ux + f[15] * uy);
    }
}
