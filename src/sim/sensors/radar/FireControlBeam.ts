import type { IRadarBlueprint } from '../catalog/RadarBlueprints';
import { clutterToNoise, fieldAt, shadowed, type Environment, type SpaceObject } from '../../environment';
import { angleOf, length, sub, wrapAngle, type Vec2 } from '../../vec';
import { Signature, RadiansPerDegree, type ISignature } from '../signals/Signature';
import { Detection } from '../signals/Detection';
import { RadarEquation } from './RadarEquation';
import { LinkMargin, type ILinkTerms } from '../LinkMargin';
import { RadarEcho, type IRadarPlot, type IRadarReturn, type EchoFilter } from './RadarEcho';
import { DetectionChances } from '../DetectionChances';
import { SensorTuning } from '../SensorTuning';
import { Waveform } from '../Waveform';
import { eBroadcastRole, eContactActivation, eObservationChannel } from '../enums';
import type { ISensorCell } from '../Observation';
import type { ObservationBuffer } from '../ObservationBuffer';
import { CmsTuning } from '../units/CmsTuning';
import { type IRadarState, RadarControls, type ILockAim } from '../units/RadarControls';

interface ILockWindow
{
    readonly bearing: number;
    readonly halfWidth: number;
    readonly aim: ILockAim;
    readonly range: number;
    readonly radius: number;
}

interface IBeamEcho extends IRadarReturn
{
    readonly strength: number;
    readonly miss: number;
}

interface ILockedEcho
{
    readonly target: ISignature;
    readonly range: number;
    readonly bearing: number;
    readonly echo: IBeamEcho;
}

/** A single due dwell, including the search within the acquisition cone and the velocity gate. */
export class FireControlBeam
{
    private constructor() {}
    /** The acquisition gate covers the same confidence band on all three axes. */
    private static readonly AcquisitionSigmas = CmsTuning.ErrorSigmas;

    /**
     * The LOCK dwell's look: its interval and the fire-control set's own range, beam and Doppler cell.
     * The Doppler cell is the dwell's coherent resolution, λ/(2·dwell), far finer than the LOCK's
     * per-pulse velocity gate (`lockVelocityGate`). The CMS can separate two returns while
     * the cloud holds the lock. Identifying either return takes further observations.
     */
    public static Cell(radar: IRadarState): ISensorCell
    {
        const fireControl = radar.spec.fireControl;
        return { Revisit_s: RadarControls.LockInterval_s(radar), Range_km: fireControl.rangeResolution_km, Bearing_rad: fireControl.beamWidth_deg * RadiansPerDegree,
            Activation: eContactActivation.Run, Radial_kms: RadarEcho.LockResolution_kms(radar.spec) };
    }

    /** Only the transverse part of the error stretches the search in angle. */
    private static HalfSpan(aim: ILockAim): number
    {
        const across = aim.across ?? Math.sqrt(Math.max(0, aim.uncertainty ** 2 - (aim.along ?? 0) ** 2));
        return FireControlBeam.AcquisitionSigmas * across;
    }

    /** The fire-control set's angular acquisition cone: its pencil beam plus the track's ±2σ search. */
    public static Cone(spec: IRadarBlueprint, from: Vec2, aim: ILockAim): { bearing: number; halfWidth: number }
    {
        const offset = sub(aim.pos, from);
        const span = FireControlBeam.HalfSpan(aim) / Math.max(1, length(offset));
        return { bearing: angleOf(offset), halfWidth: spec.fireControl.beamWidth_deg * RadiansPerDegree / 2 + span };
    }

    /** Whether the error of the mark across the line of sight fits the pencil beam, so that the beam on the mark holds the target. */
    public static Holds(spec: IRadarBlueprint, from: Vec2, aim: ILockAim): boolean
    {
        const range = Math.max(1, length(sub(aim.pos, from)));
        return FireControlBeam.HalfSpan(aim) / range <= spec.fireControl.beamWidth_deg * RadiansPerDegree / 2;
    }

    /** Geometry shared by the physical beam and its receiver. The beam covers the error across the line of
     * sight. The range window covers the error along it, which is many times smaller, and the depth s²/2R of
     * the arc on which a source s to the side has the same range. A repeater changes the
     * measured delay and velocity. The link budget still uses the distance to the ship. */
    private static Window(spec: IRadarBlueprint, own: ISignature, aim: ILockAim): ILockWindow
    {
        const range = length(sub(aim.pos, own.pos)), along = aim.along ?? aim.uncertainty;
        const side = FireControlBeam.HalfSpan(aim) ** 2;
        return { ...FireControlBeam.Cone(spec, own.pos, aim), aim, range,
            radius: FireControlBeam.AcquisitionSigmas * along + side / (2 * Math.max(1, range)) + spec.fireControl.rangeResolution_km };
    }

    private static Strongest(spec: IRadarBlueprint, own: ISignature, source: ISignature, range: number, bearing: number,
        gate?: ILockWindow, reject?: EchoFilter): IBeamEcho | null
    {
        if (gate && Math.abs(wrapAngle(bearing - gate.bearing)) > gate.halfWidth) return null;
        const fc = spec.fireControl;
        const fcEirp = RadarEquation.PeakPower_W(fc) * RadarEquation.AntennaGain({ aperture_m2: fc.aperture_m2, band_GHz: fc.emission.band_GHz });
        let best: IBeamEcho | null = null;
        for (const echo of RadarEcho.Returns(own, source, range, bearing, fc.rangeResolution_km, RadarEcho.LockResolution_kms(spec), false, fcEirp))
        {
            if (echo.range < fc.minRange_km || echo.range > fc.range_km) continue;
            if (gate && (Math.abs(echo.range - gate.range) > gate.radius || Math.abs(wrapAngle(echo.bearing - gate.bearing)) > gate.halfWidth)) continue;
            if (reject?.(echo.pos, echo.radial, echo.range)) continue;
            const strength = echo.rcs * FireControlBeam.VelocityGate(spec, echo.radial, gate?.aim);
            if (strength <= 0) continue;
            const miss = gate ? length(sub(echo.pos, gate.aim.pos)) : 0;
            if (!best || strength > best.strength || strength === best.strength && miss < best.miss)
                best = { ...echo, strength, miss };
        }
        return best;
    }

    /**
     * The physical source answering the LOCK's gate: the strongest return inside it. The gate is the
     * beam around our estimate of the held track, a range window of that estimate's error and the
     * velocity gate around its radial speed; within it the tracking loop follows the strongest echo.
     * A skin return's power goes as σ/R⁴ (the radar equation; the set's own factors are common to
     * every return), times the velocity gate's response. A DRFM repeater answers with its ship's full
     * cross-section at its ship's range, as the dwell measures it, and may win the gate for its ship:
     * a range gate filters returned delays, not the outgoing beam, so a repeater can answer from
     * another range. Only the physical source hears the illumination and gets an RWR warning. Equal
     * returns go to the one nearest the estimate; no eligible return means empty space.
     */
    public static IlluminatedObject(spec: IRadarBlueprint, own: ISignature, others: readonly ISignature[], aim: ILockAim,
        bodies: readonly SpaceObject[] = []): number | null
    {
        return FireControlBeam.StrongestReturn(spec, own, others, FireControlBeam.Window(spec, own, aim), undefined, bodies)?.target.id ?? null;
    }

    /** Transmission and reception share the gate. Only the receiver rejects blind echoes. */
    private static StrongestReturn(spec: IRadarBlueprint, own: ISignature, others: readonly ISignature[],
        gate: ILockWindow | undefined, reject?: EchoFilter, bodies?: readonly SpaceObject[], key?: number): ILockedEcho | null
    {
        let best = null;
        let bestPower = -Infinity;
        let bestMiss = Infinity;
        for (const other of others)
        {
            if (other.broadcastRole === eBroadcastRole.Nav || other.id === own.id || other.ownerId === own.id || (key !== undefined && other.id !== key)) continue;
            const offset = sub(other.pos, own.pos);
            const range = length(offset);
            const bearing = angleOf(offset);
            const echo = FireControlBeam.Strongest(spec, own, other, range, bearing, gate, reject);
            if (!echo || (bodies?.length && shadowed(bodies, own.pos, other.pos, other.id))) continue;
            const power = echo.strength / Math.max(1, range) ** 4;
            const miss = echo.miss;
            if (power > bestPower || power === bestPower && miss < bestMiss)
            {
                best = { target: other, range, bearing, echo };
                bestPower = power;
                bestMiss = miss;
            }
        }
        return best;
    }

    /**
     * The LOCK's velocity gate: its pulses are unmodulated, so the dwell is matched to one
     * Doppler. Centred on the track's RV, the gate steps over that RV's ±2σ as the beam steps over
     * the position, the dwell's energy shared among its steps (each one half-power width either side
     * of the last). An echo off its nearest step keeps sinc²(Δf·τ): a target whose RV left the gate,
     * by a hard manoeuvre or a stale velocity, breaks the lock.
     * The gate is the tracking loop's, pulse by pulse: one step is the pulse's matched-filter width
     * (about ±400 m/s for 4–8 µs), so it rejects no chaff cloud dropped at the eject speed. A cloud
     * stronger than the ship inside the range gate captures the LOCK and its semi-active rounds until
     * it leaves the range gate. This is intended: the CMS resolves the same dwell coherently
     * (`FireControlBeam.Cell`, cm/s), so the picture shows the cloud parting from the ship while the LOCK follows
     * it, and command-guided rounds, steered on the CMS track, are not seduced through the LOCK.
     */
    private static VelocityGate(spec: IRadarBlueprint, radial: number, aim?: ILockAim): number
    {
        if (aim?.radial === undefined) return 1;
        const pulse_s = spec.fireControl.emission.pulse_us * 1e-6;
        const band = spec.fireControl.emission.band_GHz;
        const offset = Waveform.DopplerShift_Hz(radial - aim.radial, band);
        const step = 2 * Waveform.PulseHalfPower_Hz(pulse_s);
        const outer = Math.floor(Waveform.DopplerShift_Hz(FireControlBeam.AcquisitionSigmas * (aim.radialSigma ?? 0), band) / step);
        const index = Math.max(-outer, Math.min(outer, Math.round(offset / step)));
        // Stop at the first null. Sidelobes outside the last filter cannot acquire a bright target.
        const residual = offset - index * step;
        return Math.abs(residual) * pulse_s >= 1 ? 0 : Waveform.PulseMismatch(residual, pulse_s) / (2 * outer + 1);
    }

    public static Receive(radar: IRadarState, own: ISignature, others: readonly ISignature[], random: () => number,
        lockKey: number | null, lockAim?: ILockAim, fireControlEffectiveness = 1, log?: ObservationBuffer,
        environment?: Environment, bodies: readonly SpaceObject[] = []): IRadarPlot | null
    {
        const spec = radar.spec;
        const fc = spec.fireControl;
        const gate = lockAim && FireControlBeam.Window(spec, own, lockAim);
        const received = FireControlBeam.StrongestReturn(spec, own, others, gate, RadarEcho.Filter(radar, own, environment), bodies, gate ? undefined : lockKey ?? undefined);
        if (!received)
        {
            log?.Miss(eObservationChannel.FireControl, lockKey, 0, gate?.bearing ?? 0);
            return null;
        }
        const { target, range, bearing, echo } = received;
        const threshold = Detection.Threshold(SensorTuning.radar.pfa);
        const beam = fc.beamWidth_deg * RadiansPerDegree;
        // The pencil beam shares its energy across the full ±2σ acquisition cone (1 beam + 2·span).
        const positions = gate ? Math.max(1, 2 * gate.halfWidth / beam) : 1;
        const fireControl = { ...fc, band_GHz: fc.emission.band_GHz };
        const field = environment && !RadarEcho.MtiOn(radar) ? fieldAt(environment, target.pos) : null;
        let masking = 0;
        if (field)
        {
            const background = Signature.RadialVelocity(own, { pos: target.pos, vel: field.vel });
            const prf = fc.prfSchedule_kHz[0];
            if (!prf || Waveform.BlindSpeedGap(echo.radial, background, prf * 1e3, fireControl.band_GHz) < RadarEcho.LockResolution_kms(spec))
                masking = clutterToNoise(field, range, fc.rangeResolution_km, beam, threshold);
        }
        const detail: ILinkTerms = { Equipment: 0, Signature: 0, Damage: 0, Interference: 0 };
        const perRcs = LinkMargin.Track(fireControl, range, fireControlEffectiveness,
            RadarEquation.JammingTowards(fireControl, own.pos, Signature.NoiseSources(others, bodies, own.pos), bearing, beam / 2), masking, positions, detail);
        const echoSnr = perRcs * echo.strength;
        const snr = RadarEcho.Measurable(echoSnr) ? echoSnr : 0;
        const chance = snr ? Detection.Probability(snr, threshold) : 0;
        if (!DetectionChances.Worth(chance))
        {
            log?.Miss(eObservationChannel.FireControl, echo.id, snr, echo.bearing, chance);
            return null;
        }
        const plot: IRadarPlot = { ...RadarEcho.Measure(spec, own, echo.id, echo.range, echo.bearing, echo.radial, snr, random, perRcs, true,
            RadarEcho.LockResolution_kms(spec), null, fc), lock: true, chance, profileQuality: detail.Damage / detail.Interference };
        if (echo.id !== target.id || echo.spoofed) plot.ghost = 'drfm';
        // Apply the same whole Doppler ambiguity to the raw reading and the apparent return.
        const alias = RadarEcho.LockRadial_kms(spec, 0, echo.radial, lockAim);
        plot.radial = plot.radial! + alias;
        log?.Hit(plot, { Bearing: echo.bearing, Motion: { pos: { ...echo.pos }, vel: { ...echo.vel } }, Radial: echo.radial + alias });
        return plot;
    }
}
