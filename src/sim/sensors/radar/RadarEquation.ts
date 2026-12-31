// The radar equation in physical units. Every set is described by what it is
// built from: average transmitter power, antenna aperture, system noise temperature, losses, and
// the solid angle its search frame covers. Targets are measured in square metres.
//
//   Search (energy spread over the frame's solid angle Ω):
//     SNR = cal · P_av · A_e · T_frame · σ / (4π · Ω · R⁴ · k · T_sys · L)
//   Track (a fire-control dwell τ on one beam position, gain G = 4π·A_e/λ²):
//     SNR = cal · P_av · τ · G · A_e · σ / ((4π)² · R⁴ · k · T_sys · L)
//   Bistatic track (a LOCK's dwell τ at gain G_t, heard on another receiver's aperture A_r):
//     SNR = cal · P_av · τ · G_t · A_r · σ / ((4π)² · R_t² · R_r² · k · T_sys · L), receiver's T_sys and L
//   Bistatic (passive receiver of aperture A_r; the illuminator's search energy per steradian):
//     SNR = cal · loss · P_av · T_look · σ · A_r / (4π · Ω · R_t² · R_r² · k · T_sys · L),
//     T_look the receiver's integration time, or one frame of a slower illuminator
//   ESM (one way: the pulse's peak power through the antenna's gain toward the listener):
//     S = P_peak · G_toward / (4π · R²) · G_rx · λ² / 4π,  heard when S ≥ the receiver's threshold
//   Noise jamming (density P_j·G_j / B_j on the air, collected over the victim's aperture):
//     J/N = P_j · G_j · A_e / (B_j · 4π · R² · k · T_sys · L)
//
// `SensorTuning.radar.calibration` multiplies the three echo equations: 1 is the physical value.

import { SensorTuning } from '../SensorTuning';
import { TransmitterPower } from '../TransmitterPower';
import { angleOf, length, sub, wrapAngle, type Vec2 } from '../../vec';
import type { ISignature } from '../signals/Signature';

/** What every set's receiver is built from. */
export interface IReceiver
{
    /** Effective antenna aperture, m². */
    aperture_m2: number;
    /** System noise temperature, K. */
    noiseTemperature_K: number;
    /** Total system losses (transmit, receive, processing), dB. */
    losses_dB: number;
}

/** A search set's transmitter and the sky it covers. */
export interface ISearchSet extends IReceiver
{
    /** Average transmitted power, kW. */
    averagePower_kW: number;
    /** Half-height of the searched band above and below the ecliptic, degrees. */
    elevation_deg: number;
    /**
     * The receiver filter's noise over a matched one, ≥ 1 (an incoherent set's wide filter,
     * Waveform.WideFilterLoss): the echo's SNR is divided by it. Absent: matched.
     */
    filterLoss?: number;
}

/** A fire-control set: its own transmitter, antenna and dwell on one target. */
export interface ITrackSet extends IReceiver
{
    averagePower_kW: number;
    /** One LOCK dwell, s: the energy it puts on one target. */
    dwell_s: number;
    /** Carrier frequency, GHz: it sets the antenna's gain (G = 4π·A_e/λ²). */
    band_GHz: number;
}

/** A radar transmitter as ESM hears it: its average power, its antenna and its pulse pattern. */
export interface ITransmitter
{
    /** Peak power of a pulse, kW (a CW or noise transmitter: its power). */
    peakPower_kW: number;
    aperture_m2: number;
    emission: { band_GHz: number; prf_kHz: number; pulse_us: number };
}

/** A physical intercept receiver, independent of the shared transmitter-power encoding. */
export interface IRfReceiver
{
    sensitivity_dBm: number;
    maxRange_km: number;
    gain_dBi: number;
}

/** A noise jammer as built: its power, antenna gain and the band it spreads its noise over. */
export interface INoiseJammer
{
    power_kW: number;
    gain_dBi: number;
    bandwidth_MHz: number;
}

/** What a passive receiver knows of an illuminator: its search energy per steradian over a look, J/sr. */
export interface IIllumination
{
    /** Average power on the air, W. */
    power_W: number;
    /** The frame's solid angle, sr. */
    solidAngle_sr: number;
    /** Search frame, s. */
    frame_s: number;
    /** Carrier, GHz: a passive receiver's beam on this echo follows it. */
    band_GHz: number;
}

export class RadarEquation
{
    private constructor() {}

    /** Boltzmann's constant, J/K. */
    public static readonly Boltzmann = 1.380649e-23;

    /** Speed of light, m/s. */
    private static readonly LightSpeed = 299_792_458;

    private static readonly MetresPerKilometre = 1_000;

    private static readonly FourPi = 4 * Math.PI;

    /** A power ratio from decibels. */
    public static DbToRatio(db: number): number
    {
        return 10 ** (db / 10);
    }

    /** Receiver noise energy per look, J: k·T_sys·L. */
    private static NoiseEnergy(set: IReceiver): number
    {
        return RadarEquation.Boltzmann * set.noiseTemperature_K * RadarEquation.DbToRatio(set.losses_dB);
    }

    /** The solid angle a search frame covers, sr: a band of ±elevation round the sky, 4π·sin(θ). */
    public static SearchSolidAngle(set: Pick<ISearchSet, 'elevation_deg'>): number
    {
        return RadarEquation.FourPi * Math.sin(Math.min(90, Math.max(0, set.elevation_deg)) * Math.PI / 180);
    }

    /** Search SNR of one square metre at `range_km`, for one frame of `frame_s` at `effectiveness`. */
    public static SearchSnrPerM2(set: ISearchSet, range_km: number, frame_s: number, effectiveness = 1): number
    {
        const r = range_km * RadarEquation.MetresPerKilometre;
        return SensorTuning.radar.calibration * effectiveness * set.averagePower_kW * RadarEquation.MetresPerKilometre * set.aperture_m2 * frame_s
    / (RadarEquation.FourPi * RadarEquation.SearchSolidAngle(set) * r ** 4 * RadarEquation.NoiseEnergy(set) * (set.filterLoss ?? 1));
    }

    /** Range at which a target of `sigma_m2` gives `snr` for one search frame, km (the inverse of searchSnrPerM2). */
    public static SearchRange(set: ISearchSet, frame_s: number, sigma_m2: number, snr: number, effectiveness = 1): number
    {
        return (RadarEquation.SearchSnrPerM2(set, 1, frame_s, effectiveness) * sigma_m2 / snr) ** 0.25;
    }

    /**
     * Half-power beamwidth of a uniformly illuminated aperture of width D across the beam,
     * θ = 0.886 λ/D, degrees.
     */
    public static BeamWidth_deg(width_m: number, band_GHz: number): number
    {
        const lambda = RadarEquation.LightSpeed / (band_GHz * 1e9);
        return 0.886 * lambda / width_m * 180 / Math.PI;
    }

    /**
     * Monopulse (or amplitude-comparison) bearing error, rad: the beam over 1.6·√(2 SNR), the
     * slope of a sum-and-difference pattern (Barton, Radar System Analysis and Modeling), never
     * better than the set's calibration floor.
     */
    public static BearingSigma_rad(beam_rad: number, floor_rad: number, snr: number): number
    {
        return Math.hypot(floor_rad, beam_rad / (1.6 * Math.sqrt(2 * snr)));
    }

    /** A tracking antenna's gain, G = 4π·A_e/λ². */
    public static AntennaGain(set: Pick<ITrackSet, 'aperture_m2' | 'band_GHz'>): number
    {
        const lambda = RadarEquation.LightSpeed / (set.band_GHz * 1e9);
        return RadarEquation.FourPi * set.aperture_m2 / lambda ** 2;
    }

    /** Track SNR of one square metre at `range_km` for one dwell at `effectiveness`. */
    public static TrackSnrPerM2(set: ITrackSet, range_km: number, effectiveness = 1): number
    {
        const r = range_km * RadarEquation.MetresPerKilometre;
        return SensorTuning.radar.calibration * effectiveness * set.averagePower_kW * RadarEquation.MetresPerKilometre * set.dwell_s * RadarEquation.AntennaGain(set) * set.aperture_m2
    / (RadarEquation.FourPi ** 2 * r ** 4 * RadarEquation.NoiseEnergy(set));
    }

    /**
     * Bistatic SNR of one square metre lit by a fire-control dwell at `illuminatorToTarget_km` and heard
     * on `receiver` at `targetToReceiver_km`: a semi-active seeker's echo of its launcher's LOCK.
     */
    public static BistaticTrackSnrPerM2(set: ITrackSet, receiver: IReceiver, illuminatorToTarget_km: number, targetToReceiver_km: number,
        effectiveness = 1): number
    {
        const rt = illuminatorToTarget_km * RadarEquation.MetresPerKilometre;
        const rr = targetToReceiver_km * RadarEquation.MetresPerKilometre;
        return SensorTuning.radar.calibration * effectiveness * set.averagePower_kW * RadarEquation.MetresPerKilometre * set.dwell_s * RadarEquation.AntennaGain(set) * receiver.aperture_m2
    / (RadarEquation.FourPi ** 2 * rt ** 2 * rr ** 2 * RadarEquation.NoiseEnergy(receiver));
    }

    /** Duty cycle PRF·τ of a pulse pattern; 1 for a continuous (CW or noise) transmitter. */
    public static DutyCycle(emission: { prf_kHz: number; pulse_us: number }): number
    {
        return TransmitterPower.DutyCycle(emission.prf_kHz, emission.pulse_us);
    }

    /** Average power, kW: the peak over the duty cycle. Data quote the peak; the radar equation needs the average. */
    public static AveragePower_kW(peakPower_kW: number, emission: { prf_kHz: number; pulse_us: number }): number
    {
        return TransmitterPower.Average_kW(peakPower_kW, emission.prf_kHz, emission.pulse_us);
    }

    /** Peak power of the pulses, W. */
    public static PeakPower_W(set: Pick<ITransmitter, 'peakPower_kW'>): number
    {
        return set.peakPower_kW * RadarEquation.MetresPerKilometre;
    }

    /** Effective isotropic radiated power, W, of a transmitter of `power_kW` through an antenna of `gain_dBi`. */
    public static Eirp_W(power_kW: number, gain_dBi: number): number
    {
        return power_kW * RadarEquation.MetresPerKilometre * RadarEquation.DbToRatio(gain_dBi);
    }

    /** Fixed reference threshold, W, for transmitter power normalization; never an observer's fit. */
    private static EsmThreshold_W(): number
    {
        return RadarEquation.DbToRatio(SensorTuning.esm.referenceSensitivity_dBm) * 1e-3;
    }

    /** Convert reference-normalized received power to this receiver's signal/threshold margin. */
    public static EsmReceiverGain(sensitivity_dBm: number): number
    {
        return RadarEquation.DbToRatio(SensorTuning.esm.referenceSensitivity_dBm - sensitivity_dBm);
    }

    /** Decode reference-normalized RF power into this receiver's signal/threshold margin. */
    public static RfReceiverMargin(range_km: number, power: number, receiver: IRfReceiver): number
    {
        if (!(range_km > 0) || range_km > receiver.maxRange_km) return 0;
        const ratio = SensorTuning.esm.rangeRef_km / range_km;
        // The encoding's reference gain/threshold cancel; the installed receiver sets reception.
        return power * ratio * ratio * RadarEquation.EsmReceiverGain(receiver.sensitivity_dBm)
    * RadarEquation.DbToRatio(receiver.gain_dBi - SensorTuning.esm.receiverGain_dBi);
    }

    /**
     * The ESM power of an emitter (LinkMargin.Esm): the power it puts into the ESM receiver at
     * esm.rangeRef_km over the fixed reference threshold. Receiver fitting changes reception via
     * esmReceiverGain, never this transmitter quantity or the catalogue power priors.
     * `eirp_W` is its peak power times its antenna's gain toward the listener. A continuous noise
     * emitter of `noiseBandwidth_MHz` spreads its power across that band while a radiometer over
     * the full band faces `(B_j / B_ch)` times one channel's noise and integrates down by `√(B_j·τ)`,
     * scaling its threshold margin by `(B_ch / B_j) · √(B_j·τ)` (Dickinson/Skolnik radiometer law).
     */
    public static EsmPowerOfEirp(eirp_W: number, band_GHz: number, noiseBandwidth_MHz = 0): number
    {
        const e = SensorTuning.esm;
        const lambda = RadarEquation.LightSpeed / (band_GHz * 1e9);
        const receiverAperture = RadarEquation.DbToRatio(e.receiverGain_dBi) * lambda ** 2 / RadarEquation.FourPi;
        const r = e.rangeRef_km * RadarEquation.MetresPerKilometre;
        const share = noiseBandwidth_MHz > 0 ? Math.min(1, e.channelBandwidth_MHz / noiseBandwidth_MHz) : 1;
        const integration = noiseBandwidth_MHz > 0 ? Math.sqrt(noiseBandwidth_MHz * 1e6 * e.update_s) : 1;
        return eirp_W / (RadarEquation.FourPi * r ** 2) * receiverAperture * share * integration / RadarEquation.EsmThreshold_W();
    }

    /** Reference healthy ESM reach, km, within the instrumented limit; no unknown observer fitting. */
    public static EsmReach_km(power: number): number
    {
        return Math.min(SensorTuning.esm.maxRange_km, SensorTuning.esm.rangeRef_km * Math.sqrt(Math.max(0, power)));
    }

    /**
     * The ESM power of a search radar: its peak power through its search beam. The frame's solid angle Ω
     * is shared among 360°/θ beam positions, so the beam's gain is G = 4π·360 / (Ω·θ): the energy the
     * search equation spreads over the frame, whatever the array behind it. The beam passes a listener
     * once a frame; the level is given as steady, because the frame is short against a contact's memory.
     */
    public static SearchEsmPower(set: Pick<ISearchSet, 'elevation_deg'> & Pick<ITransmitter, 'peakPower_kW' | 'emission'> & { beamWidth_deg: number },
        effectiveness = 1): number
    {
        const gain = RadarEquation.FourPi * 360 / (RadarEquation.SearchSolidAngle(set) * set.beamWidth_deg);
        return RadarEquation.EsmPowerOfEirp(effectiveness * RadarEquation.PeakPower_W(set) * gain, set.emission.band_GHz);
    }

    /**
     * The ESM power of a set by its antenna's own pattern: a LOCK or a homing seeker holds its main lobe
     * on its target, and everyone else hears a seeker through its sidelobes.
     */
    public static EsmPowerOf(set: ITransmitter, mainLobe: boolean, effectiveness = 1): number
    {
        const gain = mainLobe ? RadarEquation.AntennaGain({ aperture_m2: set.aperture_m2, band_GHz: set.emission.band_GHz })
            : RadarEquation.DbToRatio(SensorTuning.esm.sidelobe_dBi);
        return RadarEquation.EsmPowerOfEirp(effectiveness * RadarEquation.PeakPower_W(set) * gain, set.emission.band_GHz);
    }

    /** A jammer's noise density on the air toward its victim, W/Hz of effective radiated power (Signature.jammer). */
    public static JammerDensity(jammer: INoiseJammer, effectiveness = 1): number
    {
        return jammer.bandwidth_MHz > 0 ? effectiveness * RadarEquation.Eirp_W(jammer.power_kW, jammer.gain_dBi) / (jammer.bandwidth_MHz * 1e6) : 0;
    }

    /** A noise jammer's ESM power: its whole power through its gain, integrated over its band. */
    public static JammerEsmPower(jammer: INoiseJammer, band_GHz: number, effectiveness = 1): number
    {
        return RadarEquation.EsmPowerOfEirp(effectiveness * RadarEquation.Eirp_W(jammer.power_kW, jammer.gain_dBi), band_GHz, jammer.bandwidth_MHz);
    }

    /**
     * Jam-to-noise ratio in a radar receiver's main lobe, from a jammer of this noise density at
     * `range_km`: the noise it collects over its aperture, J₀ = density · A_e / (4πR²), over its own
     * noise density k·T_sys·L. It adds to the receiver noise of every echo.
     */
    public static JamToNoise(receiver: IReceiver, range_km: number, density: number): number
    {
        const r = range_km * RadarEquation.MetresPerKilometre;
        return density * receiver.aperture_m2 / (RadarEquation.FourPi * r ** 2) / RadarEquation.NoiseEnergy(receiver);
    }

    /** The carrier of a set on `channel` (0–3), GHz. */
    public static Carrier_GHz(band_GHz: number, channel: number): number
    {
        return band_GHz + SensorTuning.esm.channelSpacing_GHz * channel;
    }

    /** Whether a set transmits on this carrier. Sets of different bands never meet, whatever their channels. */
    public static SharesCarrier(set: ISignature['radar'], carrier_GHz: number): set is NonNullable<ISignature['radar']>
    {
        return !!set && set.power_W > 0
            && Math.abs(RadarEquation.Carrier_GHz(set.band_GHz, set.channel) - carrier_GHz) < SensorTuning.esm.channelSpacing_GHz / 2;
    }

    /**
     * Mutual interference: the noise density that another set on our carrier puts on the air, W/Hz of effective
     * radiated power, as a jammer's. Its average power through its search beam, spread over one channel, less what
     * the receiver cuts out with the pulses (`blanking_dB`).
     */
    public static CoChannelDensity(set: IIllumination): number
    {
        return RadarEquation.FourPi * set.power_W / set.solidAngle_sr / (SensorTuning.esm.channelSpacing_GHz * 1e9)
            / RadarEquation.DbToRatio(SensorTuning.radar.blanking_dB);
    }

    /**
     * Noise collected in this receiver's look direction: from jammers, and from other sets on `carrier_GHz`. The
     * jammer is reactive and tunable: Signature.jammer is the density delivered in the addressed receiving channel.
     * Its emission band is an ESM reference fingerprint, not a fixed-band cutoff or a spectral power-sharing model.
     * A negative `halfBeam` leaves the sidelobes alone: the background all round.
     */
    public static JammingTowards(receiver: IReceiver, from: Vec2, sources: readonly ISignature[], bearing: number, halfBeam: number,
        carrier_GHz?: number): number
    {
        let noise = 0;
        for (const source of sources)
        {
            let density = Math.max(0, source.jammer);
            if (carrier_GHz !== undefined && RadarEquation.SharesCarrier(source.radar, carrier_GHz)) density += RadarEquation.CoChannelDensity(source.radar);
            if (density <= 0) continue;
            const offset = sub(source.pos, from);
            const off = Math.abs(wrapAngle(angleOf(offset) - bearing));
            const lobe = off <= halfBeam ? 1 : SensorTuning.jamming.sidelobe;
            noise += RadarEquation.JamToNoise(receiver, Math.max(1e-6, length(offset)), density) * lobe;
        }
        return noise;
    }

    /**
     * How long one passive look lasts, s: the receiver adds up an illuminator's pulse train for its
     * integration time, or over one frame of an illuminator that scans more slowly.
     */
    public static PassiveLook_s(illumination: Pick<IIllumination, 'frame_s'>): number
    {
        return Math.max(illumination.frame_s, SensorTuning.passive.integration_s);
    }

    /** Bistatic SNR of one square metre over one look (`passiveLook_s`), lit at `illuminatorToTarget` km and heard at `targetToReceiver` km. */
    public static BistaticSnrPerM2(illumination: IIllumination, illuminatorToTarget_km: number, targetToReceiver_km: number,
        effectiveness = 1): number
    {
        const p = SensorTuning.passive;
        const rt = illuminatorToTarget_km * RadarEquation.MetresPerKilometre;
        const rr = targetToReceiver_km * RadarEquation.MetresPerKilometre;
        return SensorTuning.radar.calibration * p.bistaticLoss * effectiveness * illumination.power_W * RadarEquation.PassiveLook_s(illumination) * p.aperture_m2
    / (RadarEquation.FourPi * illumination.solidAngle_sr * rt ** 2 * rr ** 2 * RadarEquation.NoiseEnergy(p));
    }
}
