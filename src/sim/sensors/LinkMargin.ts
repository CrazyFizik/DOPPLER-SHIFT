// One link-margin law per sensor channel: what one look at one source is worth, before any draw.
// Every channel multiplies the same terms: its equipment over the geometry (the radar, intercept or
// radiometric range law), the source's signature, the set's damage, and divides by the interference
// it collects (jamming, clutter, a shared dwell). Gates that make a look impossible (shadow, baffles,
// blind zone, eclipse) stay with each sensor's geometry; a law answers only for a look that happens.
import { normalCdf } from './signature';
import { bistaticSnrPerM2, dbToRatio, rfReceiverMargin, searchSnrPerM2, trackSnrPerM2, type Illumination, type RfReceiver, type SearchSet, type TrackSet } from './radarEquation';
import { SENSOR_TUNING } from './tuning';

/** The terms of one margin, for inspection: margin = Equipment × Signature × Damage / Interference. */
export interface LinkTerms
{
    /** The set's margin over the geometry for a unit signature (per m², per unit ESM power or IR intensity). */
    Equipment: number;
    /** The source's signature as this channel sees it (RCS, ESM power, IR intensity); 1 when the caller applies it. */
    Signature: number;
    /** Damage and power scale. ESM also includes the fitted receiver gain relative to the reference. */
    Damage: number;
    /** What the receiver collects besides its own noise, as a divisor ≥ 1. */
    Interference: number;
}

export class LinkMargin
{
    private constructor() {}

    /** Compute the result and optionally expose the same factors without a second equipment evaluation. */
    private static Evaluate(equipment: number, signature: number, damage: number, interference: number, terms?: LinkTerms): number
    {
        if (terms)
        {
            terms.Equipment = equipment;
            terms.Signature = signature;
            terms.Damage = damage;
            terms.Interference = interference;
        }
        return equipment * signature * damage / interference;
    }

    /** Derived once from the shared tuning table. No per-observer state. */
    private static readonly InterceptThreshold = 10 ** (SENSOR_TUNING.esm.detectionMargin_dB / 10);
    private static readonly InterceptRoot = Math.sqrt(LinkMargin.InterceptThreshold);

    /** Rayleigh envelope noise crossing the threshold in one direction and frequency cell. */
    public static readonly InterceptFalseAlarm = Math.exp(-LinkMargin.InterceptThreshold);

    /**
     * Search radar, one frame: the search radar equation per square metre at the frame's dwell, over
     * the receiver's noise and what it collects (`interference` = (1 + J/N)(1 + clutter)). Per m²:
     * the caller multiplies the echo's cross-section and its Doppler response.
     */
    public static Search(set: SearchSet, range_km: number, frame_s: number, effectiveness: number, interference: number, terms?: LinkTerms): number
    {
        const equipment = range_km > 0 ? searchSnrPerM2(set, range_km, frame_s) : 0;
        return LinkMargin.Evaluate(equipment, 1, effectiveness, interference, terms);
    }

    /**
     * Fire-control radar, one dwell: the track equation per square metre, over the jamming it collects
     * in its beam (`jamToNoise`), the clutter that masks the cell (`masking`), and shared among the
     * `positions` beam positions its acquisition steps over.
     */
    public static Track(set: TrackSet, range_km: number, effectiveness: number, jamToNoise: number, masking: number, positions: number,
        terms?: LinkTerms): number
    {
        const equipment = range_km > 0 ? trackSnrPerM2(set, range_km) : 0;
        return LinkMargin.Evaluate(equipment, 1, effectiveness, (1 + jamToNoise) * (1 + masking) * positions, terms);
    }

    /**
     * Passive coherent location: the bistatic equation per square metre of an illuminator's search
     * energy, over the receiver's noise and the jamming it collects in its beam (`jamToNoise`).
     */
    public static Bistatic(illumination: Illumination, illuminatorToTarget_km: number, targetToReceiver_km: number, effectiveness: number,
        jamToNoise = 0, terms?: LinkTerms): number
    {
        const equipment = illuminatorToTarget_km > 0 && targetToReceiver_km > 0
            ? bistaticSnrPerM2(illumination, illuminatorToTarget_km, targetToReceiver_km) : 0;
        return LinkMargin.Evaluate(equipment, 1, effectiveness, 1 + jamToNoise, terms);
    }

    /**
     * ESM: an emitter's power over the reference threshold, spread as 1/R², beyond the instrumented
     * limit nothing, over the noise the receiver's channel collects (`jamToNoise` from noise jammers in
     * that channel). A margin of 1 places the signal at the nominal threshold (LinkMargin.Heard).
     */
    public static Esm(range_km: number, power: number, effectiveness: number, jamToNoise = 0, terms?: LinkTerms): number
    {
        const esm = SENSOR_TUNING.esm;
        const ratio = range_km > 0 && range_km <= esm.maxRange_km ? esm.rangeRef_km / range_km : 0;
        return LinkMargin.Evaluate(ratio * ratio, power, effectiveness, 1 + jamToNoise, terms);
    }

    /** An intercept receiver of its own (PCL's direct-pulse channel): the same law on its own threshold and antenna. */
    public static Direct(range_km: number, power: number, receiver: RfReceiver, effectiveness: number, terms?: LinkTerms): number
    {
        return LinkMargin.Evaluate(rfReceiverMargin(range_km, 1, receiver), power, effectiveness, 1, terms);
    }

    /** IRST: a plume's intensity over the star field's confusion noise in one pixel, spread as 1/R². */
    public static Infrared(intensity: number, range_km: number, effectiveness: number, terms?: LinkTerms): number
    {
        const ir = SENSOR_TUNING.ir;
        const ratio = range_km > 0 && range_km <= ir.maxRange_km ? ir.rangeRef_km / range_km : 0;
        return LinkMargin.Evaluate(ratio * ratio, intensity, effectiveness, 1, terms);
    }

    /**
     * The noise a jammer puts into one ESM channel over the channel's own noise, J/N. `power` is the
     * jammer's ESM power (radarEquation.jammerEsmPower: its whole noise, radiometrically integrated over
     * `bandwidth_MHz` and esm.update_s); the channel takes its own bandwidth's share of that noise.
     */
    public static EsmJamToNoise(range_km: number, power: number, bandwidth_MHz: number, effectiveness: number): number
    {
        const esm = SENSOR_TUNING.esm;
        if (!(bandwidth_MHz > 0) || !(range_km > 0)) return 0;
        const ratio = esm.rangeRef_km / range_km;
        // Received noise over the threshold, before the radiometer's integration gain, in this channel's share.
        const integration = Math.sqrt(bandwidth_MHz * 1e6 * esm.update_s);
        const share = Math.min(1, esm.channelBandwidth_MHz / bandwidth_MHz);
        return power * ratio * ratio * effectiveness / integration * share * LinkMargin.InterceptThreshold;
    }

    /**
     * The noise our own jammer puts into one channel of our ESM: the same law as another jammer's,
     * at the distance where free space would couple as much of its radiated power into our antenna
     * as the installation's isolation lets through, R = √(A_e · 10^(isolation/10) / 4π).
     */
    public static EsmSelfJamToNoise(power: number, bandwidth_MHz: number, band_GHz: number, effectiveness: number): number
    {
        const esm = SENSOR_TUNING.esm;
        const lambda_m = 299_792_458 / (band_GHz * 1e9);
        const aperture_m2 = dbToRatio(esm.receiverGain_dBi) * lambda_m ** 2 / (4 * Math.PI);
        const coupling_km = Math.sqrt(aperture_m2 * dbToRatio(esm.selfIsolation_dB) / (4 * Math.PI)) / 1_000;
        return LinkMargin.EsmJamToNoise(coupling_km, power, bandwidth_MHz, effectiveness);
    }

    /**
     * Whether an intercept receiver hears a steady signal of this margin on one look: a constant
     * signal in Rayleigh noise, North's approximation Pd = ½ erfc(√(−ln Pfa) − √(S + ½)), with the
     * threshold at the detection margin over the noise (−ln Pfa = 10^(margin/10)) and S the signal over
     * that noise. A margin of 1 is heard on about half the looks; the transition spans about ±1 dB.
     */
    public static Heard(margin: number): number
    {
        if (!(margin > 0)) return 0;
        return normalCdf(Math.SQRT2 * (Math.sqrt(margin * LinkMargin.InterceptThreshold + 0.5) - LinkMargin.InterceptRoot));
    }
}
