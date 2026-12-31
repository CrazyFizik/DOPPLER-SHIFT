// What a transmitter gives away besides its bearing: every emitting
// equipment model has nominal emission parameters (data/*.json), and every installed unit deviates
// from them by its own small manufacturing tolerance, the unit's fingerprint. ESM measures the
// parameters with an error that shrinks with SNR, and the CMS averages them over the dwell: the
// nominal values name the model, the deviation the very unit. The power an emitter draws heats the
// ship's radiators (IRST).
import { dataError } from '../../data';
import { Detection } from './Detection';
import { SensorTuning } from '../SensorTuning';
import { eEmitterKind } from '../enums';
import { ChannelPlan } from '../ChannelPlan';
import { createRng } from '../../rng';

/**
 * What an emitter transmits, in the equipment catalogue. A noise jammer has no pulses (PRF and
 * pulse width 0). An equipment that does not transmit has all zeros.
 */
export interface IEmission
{
    /** Carrier frequency of the first channel, GHz. Further channels step by `channelSpacing_GHz`. */
    band_GHz: number;
    /** Pulse repetition frequency, kHz. */
    prf_kHz: number;
    /** Pulse width, µs. */
    pulse_us: number;
    /** Operating-average electrical draw while transmitting, MW, including pulse duty; not peak RF power. */
    draw_MW: number;
}

/** The parameters one emitter transmits right now: its model's nominal values, its own deviation, its channel. */
export interface IEmitterParams
{
    carrier_GHz: number;
    prf_kHz: number;
    pulse_us: number;
}

/** One unit's relative deviations from its model's nominal parameters (its fingerprint). */
export interface IFingerprint
{
    carrier: number;
    prf: number;
    pulse: number;
}

/**
 * ESM's measurement of an emitter's parameters on one intercept: each with a relative error
 * σ = √(paramFloor² + paramSigma²/SNR). `sigma` carries that relative error for the CMS to weigh.
 */
export interface IMeasuredParams extends IEmitterParams
{
    sigma: number;
}

/**
 * The CMS's estimate of one emitter's parameters: the inverse-variance mean of its intercepts.
 * `weight` is Σ 1/σ², so the estimate's relative error is 1/√weight: it shrinks with dwell.
 */
export interface IEmitterEstimate
{
    kind: eEmitterKind;
    carrier_GHz: number;
    /** Relative error of the carrier's average since its last channel hop. */
    carrierSigma?: number;
    prf_kHz: number;
    pulse_us: number;
    weight: number;
    /** When it was last heard, s. */
    heard: number;
    /** When it was first heard, s. */
    since: number;
    /** The latest intercept's SNR, linear: the bridge spectrum's peak height (a hand-built estimate may leave it out). */
    snr?: number;
}

export class Emission
{
    private constructor() {}

    /** Bursts on demand (an interrogation, a reply, a message): they say a platform is there, not what it hunts with. */
    public static IsBurst(kind: eEmitterKind): boolean
    {
        return kind === eEmitterKind.Iff || kind === eEmitterKind.Transponder || kind === eEmitterKind.Datalink;
    }

    /** Check an emission block of a data file: non-negative numbers, and a band for anything that transmits. */
    public static Check(file: string, path: string, emission: IEmission): IEmission
    {
        for (const [key, value] of Object.entries(emission))
        {
            if (!(typeof value === 'number' && value >= 0 && Number.isFinite(value))) dataError(file, `${path}.${key}`, 'expected a non-negative number');
        }
        if ((emission.prf_kHz > 0) !== (emission.pulse_us > 0)) dataError(file, path, 'a pulsed emitter needs both a PRF and a pulse width');
        if (emission.prf_kHz > 0 && !(emission.band_GHz > 0)) dataError(file, path, 'a pulsed emitter needs a band');
        return emission;
    }

    /** A 32-bit string hash (FNV-1a), for seeding a unit's fingerprint from its hull and slot. */
    private static Hash(text: string): number
    {
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; i++)
        {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
        return h >>> 0;
    }

    /**
     * A unit's fingerprint: its manufacturing tolerance, drawn once from a stream keyed by the hull
     * (`hull`, e.g. side and pennant) and the slot it is installed in. The same hull always carries
     * the same deviations, so a hull heard once can be recognised again.
     */
    public static Fingerprint(hull: string, slot: string): IFingerprint
    {
        const random = createRng(Emission.Hash(`${hull}/${slot}`));
        const tolerance = SensorTuning.esm.fingerprint;
        return {
            carrier: tolerance.carrier * Detection.Gaussian(random),
            prf: tolerance.prf * Detection.Gaussian(random),
            pulse: tolerance.pulse * Detection.Gaussian(random),
        };
    }

    /** What a unit transmits on `channel` (1–4): its model's nominal parameters with its own deviation. */
    public static Transmit(emission: IEmission, fingerprint: IFingerprint, channel = 1): IEmitterParams
    {
        return {
            carrier_GHz: (emission.band_GHz + SensorTuning.esm.channelSpacing_GHz * (channel - 1)) * (1 + fingerprint.carrier),
            prf_kHz: emission.prf_kHz * (1 + fingerprint.prf),
            pulse_us: emission.pulse_us * (1 + fingerprint.pulse),
        };
    }

    public static Measure(params: IEmitterParams, snr: number, random: () => number): IMeasuredParams
    {
        const esm = SensorTuning.esm;
        const sigma = Math.hypot(esm.paramFloor, esm.paramSigma / Math.sqrt(Math.max(snr, 1)));
        return {
            carrier_GHz: params.carrier_GHz * (1 + sigma * Detection.Gaussian(random)),
            prf_kHz: params.prf_kHz * (1 + sigma * Detection.Gaussian(random)),
            pulse_us: params.pulse_us * (1 + sigma * Detection.Gaussian(random)),
            sigma,
        };
    }

    /** Relative difference of two values (0 when both are 0: a noise jammer has no pulses). */
    private static Relative(a: number, b: number): number
    {
        const scale = Math.max(Math.abs(a), Math.abs(b));
        return scale > 0 ? (a - b) / scale : 0;
    }

    /**
     * Intercept fit in combined measurement error. A fixed equipment tone uses its carrier;
     * deliberate emitters use PRF and pulse width because their carrier may hop channels.
     */
    public static ParameterDistance(estimate: IEmitterEstimate, measured: IMeasuredParams): number
    {
        const variance = 1 / estimate.weight + measured.sigma ** 2;
        if (estimate.kind === eEmitterKind.Equipment) return Emission.Relative(estimate.carrier_GHz, measured.carrier_GHz) ** 2 / variance;
        return (Emission.Relative(estimate.prf_kHz, measured.prf_kHz) ** 2 + Emission.Relative(estimate.pulse_us, measured.pulse_us) ** 2) / variance;
    }

    /**
     * ESM's intercept of one transmission. A channelised receiver hears an equipment tone in the
     * channel it falls in and reports that channel, not a finer frequency: the tone's carrier is its
     * channel's centre, where every equipment line sits (ChannelPlan), whatever the SNR. A measured
     * carrier, wandering by its error across neighbouring channels, would leave one tone in two or
     * three channels of the contact's heard spectrum. The other emitters' parameters are measured.
     */
    public static Intercept(params: IEmitterParams, kind: eEmitterKind, snr: number, random: () => number): IMeasuredParams
    {
        const measured = Emission.Measure(params, snr, random);
        if (kind !== eEmitterKind.Equipment) return measured;
        return { ...measured, carrier_GHz: ChannelPlan.Centre_GHz(ChannelPlan.ChannelOf(params.carrier_GHz)) };
    }

    /**
     * Fold one intercept into an estimate (or start one). Every carrier is averaged while it stays on
     * its channel: an intercept outside the carrier gate (`esm.carrierGate`) of the estimate is a
     * channel hop, and the carrier's average restarts from it. PRF and pulse width do not change with
     * the channel and average across hops.
     */
    public static Fold(estimate: IEmitterEstimate | undefined, kind: eEmitterKind, measured: IMeasuredParams, time: number): IEmitterEstimate
    {
        const esm = SensorTuning.esm;
        const w = 1 / measured.sigma ** 2;
        if (!estimate || estimate.kind !== kind)
        {
            return { kind, carrier_GHz: measured.carrier_GHz, carrierSigma: measured.sigma,
                prf_kHz: measured.prf_kHz, pulse_us: measured.pulse_us, weight: w, heard: time, since: time };
        }
        const total = estimate.weight + w;
        const weight = Math.min(total, esm.maxWeight);
        const carrierWeight = 1 / Emission.CarrierVariance(estimate);
        const hop = Emission.Relative(estimate.carrier_GHz, measured.carrier_GHz) ** 2 / (1 / carrierWeight + measured.sigma ** 2) > esm.carrierGate;
        const carrierTotal = carrierWeight + w;
        return {
            kind,
            carrier_GHz: hop ? measured.carrier_GHz : (estimate.carrier_GHz * carrierWeight + measured.carrier_GHz * w) / carrierTotal,
            carrierSigma: hop ? measured.sigma : 1 / Math.sqrt(Math.min(carrierTotal, esm.maxWeight)),
            prf_kHz: (estimate.prf_kHz * estimate.weight + measured.prf_kHz * w) / total,
            pulse_us: (estimate.pulse_us * estimate.weight + measured.pulse_us * w) / total,
            weight, heard: time, since: estimate.since,
        };
    }

    /** The carrier estimate's relative variance: its own average's since the last channel hop. */
    public static CarrierVariance(estimate: IEmitterEstimate): number
    {
        return (estimate.carrierSigma ?? 1 / Math.sqrt(estimate.weight)) ** 2;
    }

    /** Pulse-only model fit: the hull fingerprint uses the same coordinates as `unitDistance`. */
    public static PulseDistance(estimate: IEmitterEstimate, emission: IEmission): number
    {
        const tol = SensorTuning.esm.fingerprint;
        return Emission.Relative(estimate.prf_kHz, emission.prf_kHz) ** 2 / (1 / estimate.weight + tol.prf ** 2)
    + Emission.Relative(estimate.pulse_us, emission.pulse_us) ** 2 / (1 / estimate.weight + tol.pulse ** 2);
    }

    /**
     * Model fit in carrier, PRF and pulse width. Search radars may use any of four known channels;
     * the other emitters use their fixed nominal carrier. No unit identity is inferred from a band.
     */
    public static ModelDistance(estimate: IEmitterEstimate, emission: IEmission): number
    {
        let carrier = Infinity;
        const channels = estimate.kind === eEmitterKind.Radar ? SensorTuning.radar.channels : 1;
        for (let channel = 0; channel < channels; channel++)
        {
            const nominal = emission.band_GHz + channel * SensorTuning.esm.channelSpacing_GHz;
            carrier = Math.min(carrier, Emission.Relative(estimate.carrier_GHz, nominal) ** 2);
        }
        return Emission.PulseDistance(estimate, emission)
    + carrier / (Emission.CarrierVariance(estimate) + SensorTuning.esm.fingerprint.carrier ** 2);
    }

    /**
     * How well an estimate fits one unit's actual parameters (its model's nominal values and its
     * fingerprint): the hull library's test. Only the estimate's own error counts.
     */
    public static UnitDistance(estimate: IEmitterEstimate, params: IEmitterParams): number
    {
        return (Emission.Relative(estimate.prf_kHz, params.prf_kHz) ** 2 + Emission.Relative(estimate.pulse_us, params.pulse_us) ** 2) * estimate.weight;
    }
}
