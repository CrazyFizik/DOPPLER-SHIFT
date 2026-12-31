/** The speed of light, km/s. */
const LightSpeed_kms = 299_792.458;

/**
 * A pulsed radar's waveform arithmetic: the PRF a search range needs,
 * range folding, Doppler aliasing, blind speeds against clutter and eclipsing. Pure formulas, used
 * by the radar looks.
 */
export class Waveform
{
    /**
     * A chirped pulse's range–Doppler coupling, km of range per km/s of RV (s): a Doppler shift
     * f_D = 2v/λ moves the compressed peak by f_D·τ/B in delay, with B = c/(2·ΔR) the bandwidth
     * that gives the range resolution ΔR. In range that is v·τ·f₀/B = 2·τ·f₀·ΔR/c · v. Up-chirp
     * sign: an opening echo (RV > 0) reads farther, a closing one nearer.
     */
    public static RangeDopplerCoupling_s(pulse_us: number, band_GHz: number, rangeResolution_km: number): number
    {
        return 2 * pulse_us * 1e-6 * band_GHz * 1e9 * rangeResolution_km / LightSpeed_kms;
    }

    /** The range a pulse covers while it is sent, cτ/2, km: the receiver's blind zone. */
    public static PulseLength_km(pulse_us: number): number
    {
        return LightSpeed_kms * pulse_us * 1e-6 / 2;
    }

    /** The bandwidth a range resolution needs, c / 2ΔR, Hz: the matched filter's width. */
    public static Bandwidth_Hz(rangeResolution_km: number): number
    {
        return LightSpeed_kms / (2 * rangeResolution_km);
    }

    /** Pulse time–bandwidth product, τ·B: 1 for an unmodulated pulse, > 1 for a compressed chirp. */
    public static TimeBandwidth(pulse_us: number, rangeResolution_km: number): number
    {
        return pulse_us * 1e-6 * Waveform.Bandwidth_Hz(rangeResolution_km);
    }

    /**
     * Coherent processing interval (CPI) of a burst of `pulses` pulses spaced at `prf_Hz`, s:
     * (n − 1) / PRF + τ from the leading edge of the first pulse to the trailing edge of the last
     * (Skolnik, Introduction to Radar Systems). Reduces to τ for a single pulse.
     */
    public static CoherentTime_s(pulses: number, prf_Hz: number, pulse_us: number): number
    {
        const pulse_s = pulse_us * 1e-6;
        return pulses > 1 && prf_Hz > 0 ? (pulses - 1) / prf_Hz + pulse_s : pulse_s;
    }

    /** Doppler resolution of a coherent search burst, λ / (2·T_CPI), km/s. */
    public static SearchDopplerResolution_kms(band_GHz: number, pulses: number, prf_Hz: number, pulse_us: number): number
    {
        return Waveform.DopplerResolution_kms(band_GHz, Waveform.CoherentTime_s(pulses, prf_Hz, pulse_us));
    }

    /** The Doppler shift of a radial speed on a carrier, 2v/λ, Hz (positive opening). */
    public static DopplerShift_Hz(radial_kms: number, band_GHz: number): number
    {
        return 2 * radial_kms / Waveform.Wavelength_km(band_GHz);
    }

    /**
     * A coherent filter bank's response to an echo shifted by `doppler_Hz` (eRadarProcessing.Doppler):
     * filters matched every B/2 across ±`coverage_Hz` (the outermost at the multiple of B/2 nearest
     * the edge). The echo is matched in the nearest filter; along a chirp's ridge its peak keeps
     * (1 − |offset| / B)² of the power, so it straddles at most 2.5 dB inside the bank and fades out
     * within one bandwidth beyond it. Returns that power share and the filter's own shift, Hz.
     */
    public static FilterBank(doppler_Hz: number, bandwidth_Hz: number, coverage_Hz: number): { Gain: number; Filter_Hz: number }
    {
        const spacing = bandwidth_Hz / 2;
        const outer = Math.round(coverage_Hz / spacing);
        const index = Math.max(-outer, Math.min(outer, Math.round(doppler_Hz / spacing)));
        const filter = index * spacing;
        const offset = Math.abs(doppler_Hz - filter);
        return { Gain: Math.max(0, 1 - offset / bandwidth_Hz) ** 2, Filter_Hz: filter };
    }

    /**
     * One wide receiver filter that passes ±`coverage_Hz` of Doppler (eRadarProcessing.Incoherent):
     * the share of an echo's spectrum, B wide, still inside it. Within the window it is all;
     * beyond, the echo slides out and is gone one bandwidth later.
     */
    public static WideFilter(doppler_Hz: number, bandwidth_Hz: number, coverage_Hz: number): number
    {
        return Math.max(0, Math.min(1, 1 - (Math.abs(doppler_Hz) - coverage_Hz) / bandwidth_Hz));
    }

    /** The noise a wide filter lets in over a matched one, (B + 2·coverage) / B: its SNR loss. */
    public static WideFilterLoss(bandwidth_Hz: number, coverage_Hz: number): number
    {
        return (bandwidth_Hz + 2 * coverage_Hz) / bandwidth_Hz;
    }

    /**
     * An unmodulated pulse's matched filter off its Doppler by `offset_Hz`: sinc²(offset·τ) of the
     * power, half at 0.443/τ and none at 1/τ (a LOCK's velocity gate).
     */
    public static PulseMismatch(offset_Hz: number, pulse_s: number): number
    {
        const x = Math.PI * offset_Hz * pulse_s;
        return Math.abs(x) < 1e-9 ? 1 : (Math.sin(x) / x) ** 2;
    }

    /** Where sinc² falls to half: an unmodulated pulse's matched filter keeps half its power this far off, Hz. */
    public static PulseHalfPower_Hz(pulse_s: number): number
    {
        return Waveform.SincHalfPower / pulse_s;
    }

    /**
     * The repetition rate that leaves `range_km` unambiguous: c / 2R, Hz. A search set repeats the
     * code of its pulse train at this rate. The pulses inside the train follow the emission's own PRF.
     */
    public static SearchPrf_Hz(range_km: number): number
    {
        return LightSpeed_kms / (2 * range_km);
    }

    /** Beam positions covering a full 360° azimuth scan for a half-power beam of `beamWidth_deg`. */
    public static BeamCount(beamWidth_deg: number): number
    {
        return 360 / beamWidth_deg;
    }

    /**
     * The search frame at an instrumented range, s: in every beam position across the circle each of
     * the beam's `pulses` waits 2R/c for its echo before the beam moves on.
     */
    public static SearchFrame_s(beamWidth_deg: number, pulses: number, range_km: number): number
    {
        return Waveform.BeamCount(beamWidth_deg) * pulses * 2 * range_km / LightSpeed_kms;
    }

    /** Doppler resolution of a coherent measurement lasting `time_s`: λ / 2T, km/s. */
    public static DopplerResolution_kms(band_GHz: number, time_s: number): number
    {
        return Waveform.Wavelength_km(band_GHz) / (2 * time_s);
    }

    /** The unambiguous radial span of one PRF, λ·PRF/2, km/s: a Doppler reading repeats every span. */
    public static RadialSpan_kms(prf_Hz: number, band_GHz: number): number
    {
        return Waveform.Wavelength_km(band_GHz) * prf_Hz / 2;
    }

    /** Unambiguous range of a uniform pulse train at `prf_Hz`, c / (2·PRF), km. */
    public static UnambiguousRange_km(prf_Hz: number): number
    {
        return LightSpeed_kms / (2 * prf_Hz);
    }

    /** The range an echo from `range_km` shows at this PRF: folded into the unambiguous interval, km. */
    public static FoldedRange_km(range_km: number, prf_Hz: number): number
    {
        const unambiguous = Waveform.UnambiguousRange_km(prf_Hz);
        return ((range_km % unambiguous) + unambiguous) % unambiguous;
    }

    /** Fraction of radial velocities rejected by a periodic MTI notch of half-width `halfWidth_kms` at `prf_Hz`. */
    public static MtiBlindFraction(halfWidth_kms: number, prf_Hz: number, band_GHz: number): number
    {
        if (!(halfWidth_kms > 0) || !(prf_Hz > 0)) return 0;
        const span = Waveform.RadialSpan_kms(prf_Hz, band_GHz);
        return span > 0 ? Math.min(1, 2 * halfWidth_kms / span) : 1;
    }

    /** The radial speed a pulse-Doppler measurement shows: aliased into ±λ·PRF/4, km/s. */
    public static AliasedRadial(rv_kms: number, prf_Hz: number, band_GHz: number): number
    {
        const span = Waveform.Wavelength_km(band_GHz) * prf_Hz / 2;
        const shifted = ((rv_kms + span / 2) % span + span) % span;
        return shifted - span / 2;
    }

    /**
     * How far the target's aliased Doppler lies from the clutter's, km/s: near zero the target sits
     * in a blind speed and MTI cancels it with the clutter.
     */
    public static BlindSpeedGap(rv_kms: number, clutterRv_kms: number, prf_Hz: number, band_GHz: number): number
    {
        return Math.abs(Waveform.AliasedRadial(rv_kms - clutterRv_kms, prf_Hz, band_GHz));
    }

    /** Whether an echo from `range_km` returns while the radar transmits (duty: pulse / PRI). */
    public static Eclipsed(range_km: number, prf_Hz: number, duty: number): boolean
    {
        const delay = 2 * range_km / LightSpeed_kms * prf_Hz;
        return delay - Math.floor(delay) < duty;
    }

    /**
     * What eclipsing costs a search set, dB. The receiver is blanked for the pulse share `duty` of the
     * train. The stagger spreads that share evenly over all ranges, so an echo from any range keeps
     * 1 − duty of its pulses.
     */
    public static EclipseLoss_dB(duty: number): number
    {
        return -10 * Math.log10(1 - duty);
    }

    /** sinc²(x) = ½ at x = 0.4429 (sin(πx)/(πx), solved numerically). */
    private static readonly SincHalfPower = 0.4429;

    private static Wavelength_km(band_GHz: number): number
    {
        return LightSpeed_kms / (band_GHz * 1e9);
    }
}
