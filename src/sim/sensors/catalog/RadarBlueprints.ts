// Radar sets as built. Three search radars (data/radars.json) and three
// fire-control marks (data/fireControl.json); a ship blueprint names one of each, and RadarBlueprints.Fit joins
// them into the installed radar fit. The ship installs a SearchRadar and a FireControlRadar from it
// (ship/units.ts). Plain data, one entry per model, so balance changes stay in one place.

import { eRadarProcessing, eRangeDoppler, eSearchPattern } from '../enums';
import { Waveform } from '../Waveform';
import radars from '../../../../data/radars.json';
import fireControl from '../../../../data/fireControl.json';
import { checkShape, withIds } from '../../data';
import { Emission, type IEmission } from '../signals/Emission';
import { RadarEquation, type ISearchSet, type ITrackSet } from '../radar/RadarEquation';
import { Detection } from '../signals/Detection';
import { TransmitterPower } from '../TransmitterPower';

/**
 * A fire-control radar, a ship unit of its own (data/fireControl.json): it locks and illuminates
 * nothing beyond its range. Three marks: FCR-150Ku 15,000 km, FCR-200Ku 20,000 km, FCR-300Ku 30,000 km; "none"
 * for a set without one (a merchant).
 */
export interface IFireControlBlueprint extends Omit<ITrackSet, 'band_GHz'>
{
    /** Outermost range for a detailed profile on a held contact, km. */
    profileRange_km: number;
    id: string;
    /** The LOCK dwell repeats this often, s (0: no fire-control radar). */
    lockInterval_s: number;
    /**
     * The PRFs the set can use, kHz, the tracking one first: it hops among them to avoid
     * eclipsing, and at acquisition all of them together resolve the Doppler ambiguity.
     */
    prfSchedule_kHz: readonly number[];
    /** Peak power of a pulse, kW (data); averagePower_kW is derived from it and the duty cycle on load. */
    peakPower_kW: number;
    /** Transmitter efficiency, RF out over electrical in; the draw is derived (TransmitterPower.Draw_MW). */
    transmitterEfficiency: number;
    /** Receiver, processor and cooling load while on, kW. */
    hotel_kW: number;
    name: string;
    description: string;
    mass_t: number;
    range_km: number;
    /** What its LOCK transmits: heard by the target's ESM and RWR. Its PRF is the schedule's first, derived on load. */
    emission: IEmission;

    // Fire control is its own radar: the LOCK measures with these, never with the search set's.
    /** Derived on load: the diameter of a circular dish of the aperture, 2·√(A/π), m (0: no set). */
    arrayWidth_m: number;
    /** Derived on load from the band and the dish: the pencil beam, degrees (0: no set). */
    beamWidth_deg: number;
    /** Range resolution, km: the compressed pulse. A plain pulse resolves its own length, cτ/2. */
    rangeResolution_km: number;
    /** Derived on load: the blind zone while its pulse goes out, cτ/2, km. */
    minRange_km: number;
    /** Range accuracy, km: no LOCK plot is better (timing). */
    accuracy_km: number;
    /** Bearing accuracy, degrees: no LOCK plot is better (boresight). */
    bearingAccuracy_deg: number;
    /** Dish slew rate between designated bearings, degrees/s (0: no fire-control radar). */
    slewRate_deg_s: number;
}

export type FireControlMark = keyof typeof fireControl;

/** A search radar model (data/radars.json). */
export interface ISearchRadarBlueprint extends ISearchSet
{
    /** How this display presents an ambiguous position. */
    searchPattern: eSearchPattern;
    /** Outermost range for a profile assembled over successive sweeps, km. */
    profileRange_km: number;
    id: string;
    description: string;
    /** Name on the damage board. */
    name: string;
    /** Installed mass, t (carved out of the blueprint's sensors mass). */
    mass_t: number;

    // Transmitter and receiver (ISearchSet, RadarEquation.ts): aperture, noise temperature, losses and
    // the searched band. The data quote the peak power of a pulse; the average power the radar
    // equation integrates is the peak times the duty cycle (PRF · pulse width), derived on load.
    // The peak sets how loud the set is to ESM.
    /** Peak power of a pulse, kW. */
    peakPower_kW: number;
    /** Transmitter efficiency, RF out over electrical in; the draw is derived (TransmitterPower.Draw_MW). */
    transmitterEfficiency: number;
    /** Receiver, processor and cooling load while on, kW. */
    hotel_kW: number;

    // Coverage.
    /** Derived on load: the blind zone, cτ/2, km. The receiver is blanked while the pulse goes out. */
    minRange_km: number;
    /** The farthest instrumented range RANGE can select, km. */
    maxRange_km: number;

    // The waveform: a staggered train of the emission's pulses at its PRF. The train carries a code that
    // repeats at c/2R of the selected RANGE (Waveform.SearchPrf_Hz), which is what makes RANGE
    // unambiguous, and the frame is the beam positions times the pulses in a beam times 2R/c
    // (Waveform.SearchFrame_s). So the duty cycle PRF·τ gives the average power, and the pulses it blanks
    // cost every range the same share, which `losses_dB` includes.
    /**
     * How many pulses the search beam sends in one position, waiting 2R/c after each. A long wave makes
     * the beam wide and the positions few, which leaves time for more pulses in the same frame. The energy
     * of a look follows from the frame, so their number does not change what a look is worth. A Doppler
     * bank adds them coherently across their CPI, T_CPI = (n − 1)/PRF + τ, so RV resolves to λ / (2·T_CPI)
     * and requires at least two pulses per beam. An incoherent set adds their power, and the little that
     * this loses is in `losses_dB`.
     */
    pulsesPerBeam: number;
    /**
     * Full MTI rejection width as a fraction of the search set's coherent radial velocity resolution.
     * In debris fields the same physical notch repeats at every PRF blind speed (multiples of λ·PRF/2).
     * The notch covers the drift of rocks and debris, so a finer resolution takes a larger share.
     */
    mtiNotchShare: number;

    // Resolution: one look's error at SNR 1; it shrinks as 1/√(2·SNR).
    /** Range resolution, km (the pulse's compressed length). */
    rangeResolution_km: number;
    /**
     * The plot extractor and the chirp's range–Doppler coupling (Waveform.RangeDopplerCoupling_s):
     * corrected by the measured RV, left as a bias, or none for an unmodulated pulse.
     */
    rangeDoppler: eRangeDoppler;
    /** Echo processing: a coherent Doppler filter bank (RV, MTI) or one wide incoherent filter. */
    processing: eRadarProcessing;
    /**
     * The radial speeds the receiver passes, ±km/s: the bank's span, or the wide filter's window
     * (paid in noise, `filterLoss`). Faster echoes fade out within one bandwidth (Waveform).
     * A round adds up to 8.5 km/s to two ships closing at 8.4, 17 km/s in all. A bank grows for free,
     * so the Doppler sets take ±24 with room to spare. The wide filter pays, and stays at ±10.
     */
    dopplerCoverage_kms: number;
    /** Derived on load: the wide filter's noise over a matched one (1 for a filter bank). */
    filterLoss: number;
    /**
     * The width across azimuth the search beam is formed with, m. An electronic array broadens its
     * search beam to keep the frame short, so this is narrower than the array itself (`aperture_m2`).
     */
    arrayWidth_m: number;
    /**
     * Derived on load from the band and the array width: the beam width, degrees. It sets the bearing
     * error, the search frame, the jammer's main lobe and the spread of a strobe.
     */
    beamWidth_deg: number;

    // Accuracy: what no echo and no number of looks removes (timing, boresight, calibration).
    /** Range accuracy, km: no plot is better, and no track settles below it. */
    accuracy_km: number;
    /** Bearing accuracy, degrees: the same across the line of sight (km grows with range). */
    bearingAccuracy_deg: number;

    /**
     * Refinement quality: how fast a track's first offset shrinks in ideal conditions. A strong look
     * a minute after the last keeps exp(−refinement) of the offset; weak or crowded looks
     * keep more.
     */
    refinement: number;

    /** What the search set transmits: band, pulse pattern and the power it draws. */
    emission: IEmission;
}

/**
 * A ship's radar fit: its search radar and the fire-control mark beside it (ships.json `radar` and
 * `fireControl`). Both masses are carved out of the blueprint's sensors mass.
 */
export interface IRadarBlueprint extends ISearchRadarBlueprint
{
    fireControl: IFireControlBlueprint;
}

export type SearchRadarModel = keyof typeof radars;

/** Complete derived physical summary of one search radar blueprint (single source of truth for tests and tables). */
export interface ISearchRadarSummary
{
    readonly Id: string;
    readonly Name: string;
    readonly Duty: number;
    readonly AveragePower_kW: number;
    readonly Draw_MW: number;
    readonly BeamWidth_deg: number;
    readonly BeamCount: number;
    readonly MinRange_km: number;
    readonly Bandwidth_kHz: number;
    readonly TimeBandwidth: number;
    readonly RangeDopplerCoupling_s: number;
    readonly CoherentTime_us: number;
    readonly DopplerResolution_kms: number;
    readonly RadialSpan_kms: number;
    readonly MtiHalfWidth_kms: number;
    readonly MtiBlindFraction: number;
    readonly EclipseLoss_dB: number;
    readonly FrameAtMax_s: number;
    readonly FrameAt20k_s: number;
    readonly FrameAtMin_s: number;
    readonly MedianRange30s_km: number;
    readonly MedianRange60s_km: number;
}

/** Complete derived physical summary of one fire-control radar blueprint. */
export interface IFireControlSummary
{
    readonly Id: string;
    readonly Name: string;
    readonly Duty: number;
    readonly AveragePower_kW: number;
    readonly Draw_MW: number;
    readonly ArrayWidth_m: number;
    readonly BeamWidth_deg: number;
    readonly MinRange_km: number;
    readonly Bandwidth_kHz: number;
    readonly TimeBandwidth: number;
    readonly LockResolution_kms: number;
    readonly RadialSpan_kms: number;
    readonly PulseDopplerResolution_kms: number;
}

checkShape('fireControl.json', fireControl, fireControl.fcr200Ku);
checkShape('radars.json', radars, radars.nsr400L);

export class RadarBlueprints
{
    private constructor() {}

    public static readonly FireControl: Readonly<Record<FireControlMark, IFireControlBlueprint>> = Object.fromEntries(Object.entries(withIds(fireControl))
        .map(([id, set]) =>
        {
            const prfSchedule_kHz: readonly number[] = set.prfSchedule_kHz;
            // The LOCK tracks on the schedule's first PRF; the others resolve the Doppler ambiguity.
            const pulses = { ...set.emission, prf_kHz: prfSchedule_kHz[0] ?? 0 };
            const emission = Emission.Check('fireControl.json', `${id}.emission`, { ...pulses,
                draw_MW: TransmitterPower.Draw_MW(RadarEquation.AveragePower_kW(set.peakPower_kW, pulses), set.transmitterEfficiency, set.hotel_kW) });
            const fitted = set.lockInterval_s > 0;
            if (!(set.profileRange_km >= 0 && set.profileRange_km <= set.range_km)) throw new Error(`fireControl.json: ${id}: invalid profile range`);
            const arrayWidth_m = fitted ? 2 * Math.sqrt(set.aperture_m2 / Math.PI) : 0;
            if (fitted)
            {
                if (!(set.aperture_m2 > 0) || !(set.rangeResolution_km > 0)) throw new Error(`fireControl.json: ${id}: a fitted set needs aperture_m2 and rangeResolution_km`);
                if (!(set.slewRate_deg_s > 0)) throw new Error(`fireControl.json: ${id}: a fitted set needs a positive slewRate_deg_s`);
                // A chirp compresses (τ·B > 1); a plain pulse resolves its own length (τ·B = 1).
                const timeBandwidth = Waveform.TimeBandwidth(emission.pulse_us, set.rangeResolution_km);
                if (timeBandwidth < 0.99) throw new Error(`fireControl.json: ${id}: pulse ${emission.pulse_us} µs cannot resolve ${set.rangeResolution_km} km (τ·B = ${timeBandwidth.toFixed(2)})`);
            }
            else if (set.slewRate_deg_s !== 0)
            {
                throw new Error(`fireControl.json: ${id}: an unfitted set must have slewRate_deg_s = 0`);
            }
            return [id, { ...set, prfSchedule_kHz, emission, arrayWidth_m, averagePower_kW: RadarEquation.AveragePower_kW(set.peakPower_kW, emission),
                beamWidth_deg: fitted ? RadarEquation.BeamWidth_deg(arrayWidth_m, emission.band_GHz) : 0,
                minRange_km: Waveform.PulseLength_km(emission.pulse_us) }];
        })) as Record<FireControlMark, IFireControlBlueprint>;

    /** The search radars as built: data/radars.json, one entry per model; its key is its id (edit there). */
    public static readonly Search: Readonly<Record<SearchRadarModel, ISearchRadarBlueprint>> = Object.fromEntries(Object.entries(withIds(radars))
        .map(([id, set]) =>
        {
            const emission = Emission.Check('radars.json', `${id}.emission`, { ...set.emission,
                draw_MW: TransmitterPower.Draw_MW(RadarEquation.AveragePower_kW(set.peakPower_kW, set.emission), set.transmitterEfficiency, set.hotel_kW) });
            const rangeDoppler = set.rangeDoppler as eRangeDoppler;
            const searchPattern = set.searchPattern as eSearchPattern;
            if (!Object.values(eSearchPattern).includes(searchPattern)) throw new Error(`radars.json: ${id}.searchPattern must be one of ${Object.values(eSearchPattern).join(', ')}`);
            if (!(set.profileRange_km >= 0 && set.profileRange_km <= set.maxRange_km)) throw new Error(`radars.json: ${id}: invalid profile range`);
            if (!Object.values(eRangeDoppler).includes(rangeDoppler)) throw new Error(`radars.json: ${id}.rangeDoppler must be one of ${Object.values(eRangeDoppler).join(', ')}`);
            const processing = set.processing as eRadarProcessing;
            if (!Object.values(eRadarProcessing).includes(processing)) throw new Error(`radars.json: ${id}.processing must be one of ${Object.values(eRadarProcessing).join(', ')}`);
            // The pulse and its resolution must agree: a chirp compresses (τ·B > 1), a plain pulse resolves
            // its own length (cτ/2 = ΔR).
            const bandwidth_Hz = Waveform.Bandwidth_Hz(set.rangeResolution_km);
            const timeBandwidth = Waveform.TimeBandwidth(emission.pulse_us, set.rangeResolution_km);
            if (rangeDoppler === eRangeDoppler.None ? Math.abs(timeBandwidth - 1) > 0.01 : timeBandwidth <= 1)
            {
                throw new Error(`radars.json: ${id}: pulse ${emission.pulse_us} µs and resolution ${set.rangeResolution_km} km give τ·B = ${timeBandwidth.toFixed(2)}; a chirp needs more than 1, a plain pulse 1 (within 1 %)`);
            }
            if (processing === eRadarProcessing.Incoherent && rangeDoppler === eRangeDoppler.Corrected)
            {
                throw new Error(`radars.json: ${id}: an incoherent set measures no RV to correct its chirp by`);
            }
            if (!(set.dopplerCoverage_kms > 0)) throw new Error(`radars.json: ${id}.dopplerCoverage_kms must be positive`);
            const eclipse_dB = Waveform.EclipseLoss_dB(RadarEquation.DutyCycle(emission));
            if (!(eclipse_dB < set.losses_dB))
            {
                throw new Error(`radars.json: ${id}: eclipsing alone costs ${eclipse_dB.toFixed(1)} dB, more than its losses_dB`);
            }
            if (!(set.arrayWidth_m > 0)) throw new Error(`radars.json: ${id}.arrayWidth_m must be positive`);
            if (!(Number.isInteger(set.pulsesPerBeam) && set.pulsesPerBeam >= 1)) throw new Error(`radars.json: ${id}.pulsesPerBeam must be a whole number of pulses`);
            if (processing === eRadarProcessing.Doppler && set.pulsesPerBeam < 2)
            {
                throw new Error(`radars.json: ${id}: coherent Doppler/MTI processing requires at least 2 pulsesPerBeam (got ${set.pulsesPerBeam})`);
            }
            if (processing === eRadarProcessing.Incoherent && set.mtiNotchShare !== 0)
            {
                throw new Error(`radars.json: ${id}: an incoherent set has no MTI (mtiNotchShare must be 0)`);
            }
            if (processing === eRadarProcessing.Doppler)
            {
                const prf_Hz = emission.prf_kHz * 1e3;
                const resolution = Waveform.SearchDopplerResolution_kms(emission.band_GHz, set.pulsesPerBeam, prf_Hz, emission.pulse_us);
                const blindFraction = Waveform.MtiBlindFraction(set.mtiNotchShare / 2 * resolution, prf_Hz, emission.band_GHz);
                if (!(set.mtiNotchShare >= 0 && blindFraction < 0.5))
                {
                    throw new Error(`radars.json: ${id}: MTI notch blanks ${(blindFraction * 100).toFixed(1)} % of the PRF velocity span (must be < 50 %)`);
                }
            }
            const filterLoss = processing === eRadarProcessing.Incoherent
                ? Waveform.WideFilterLoss(bandwidth_Hz, Waveform.DopplerShift_Hz(set.dopplerCoverage_kms, emission.band_GHz)) : 1;
            return [id, { ...set, searchPattern, rangeDoppler, processing, filterLoss, emission, averagePower_kW: RadarEquation.AveragePower_kW(set.peakPower_kW, emission),
                beamWidth_deg: RadarEquation.BeamWidth_deg(set.arrayWidth_m, emission.band_GHz), minRange_km: Waveform.PulseLength_km(emission.pulse_us) }];
        })) as Record<SearchRadarModel, ISearchRadarBlueprint>;

    /** A search radar with a fire-control mark beside it. */
    public static Fit(search: ISearchRadarBlueprint, fireControl: IFireControlBlueprint): IRadarBlueprint
    {
        return { ...search, fireControl };
    }

    /** Compute every derived physical figure of a search radar from one canonical source of truth. */
    public static DescribeSearch(set: ISearchRadarBlueprint, referenceRcs_m2 = 256, minRangeScale_km = 500): ISearchRadarSummary
    {
        const prf_Hz = set.emission.prf_kHz * 1e3;
        const duty = RadarEquation.DutyCycle(set.emission);
        const cpi_s = Waveform.CoherentTime_s(set.pulsesPerBeam, prf_Hz, set.emission.pulse_us);
        const dopplerResolution_kms = set.processing === eRadarProcessing.Doppler
            ? Waveform.SearchDopplerResolution_kms(set.emission.band_GHz, set.pulsesPerBeam, prf_Hz, set.emission.pulse_us)
            : Infinity;
        const mtiHalfWidth_kms = set.processing === eRadarProcessing.Doppler ? set.mtiNotchShare / 2 * dopplerResolution_kms : 0;
        return {
            Id: set.id,
            Name: set.name,
            Duty: duty,
            AveragePower_kW: set.averagePower_kW,
            Draw_MW: set.emission.draw_MW,
            BeamWidth_deg: set.beamWidth_deg,
            BeamCount: Waveform.BeamCount(set.beamWidth_deg),
            MinRange_km: set.minRange_km,
            Bandwidth_kHz: Waveform.Bandwidth_Hz(set.rangeResolution_km) / 1e3,
            TimeBandwidth: Waveform.TimeBandwidth(set.emission.pulse_us, set.rangeResolution_km),
            RangeDopplerCoupling_s: set.rangeDoppler === eRangeDoppler.None ? 0
                : Waveform.RangeDopplerCoupling_s(set.emission.pulse_us, set.emission.band_GHz, set.rangeResolution_km),
            CoherentTime_us: cpi_s * 1e6,
            DopplerResolution_kms: dopplerResolution_kms,
            RadialSpan_kms: Waveform.RadialSpan_kms(prf_Hz, set.emission.band_GHz),
            MtiHalfWidth_kms: mtiHalfWidth_kms,
            MtiBlindFraction: Waveform.MtiBlindFraction(mtiHalfWidth_kms, prf_Hz, set.emission.band_GHz),
            EclipseLoss_dB: Waveform.EclipseLoss_dB(duty),
            FrameAtMax_s: Waveform.SearchFrame_s(set.beamWidth_deg, set.pulsesPerBeam, set.maxRange_km),
            FrameAt20k_s: Waveform.SearchFrame_s(set.beamWidth_deg, set.pulsesPerBeam, 20_000),
            FrameAtMin_s: Waveform.SearchFrame_s(set.beamWidth_deg, set.pulsesPerBeam, minRangeScale_km),
            MedianRange30s_km: RadarEquation.SearchRange(set, 30, referenceRcs_m2, Detection.ReferenceSnr),
            MedianRange60s_km: RadarEquation.SearchRange(set, 60, referenceRcs_m2, Detection.ReferenceSnr),
        };
    }

    /** Compute every derived physical figure of a fire-control radar from one canonical source of truth. */
    public static DescribeFireControl(set: IFireControlBlueprint): IFireControlSummary
    {
        const fitted = set.lockInterval_s > 0;
        const prf_Hz = set.emission.prf_kHz * 1e3;
        return {
            Id: set.id,
            Name: set.name,
            Duty: fitted ? RadarEquation.DutyCycle(set.emission) : 0,
            AveragePower_kW: set.averagePower_kW,
            Draw_MW: set.emission.draw_MW,
            ArrayWidth_m: set.arrayWidth_m,
            BeamWidth_deg: set.beamWidth_deg,
            MinRange_km: set.minRange_km,
            Bandwidth_kHz: fitted ? Waveform.Bandwidth_Hz(set.rangeResolution_km) / 1e3 : 0,
            TimeBandwidth: fitted ? Waveform.TimeBandwidth(set.emission.pulse_us, set.rangeResolution_km) : 0,
            LockResolution_kms: fitted ? Waveform.DopplerResolution_kms(set.emission.band_GHz, set.dwell_s) : Infinity,
            RadialSpan_kms: fitted ? Waveform.RadialSpan_kms(prf_Hz, set.emission.band_GHz) : 0,
            PulseDopplerResolution_kms: fitted ? Waveform.DopplerResolution_kms(set.emission.band_GHz, set.emission.pulse_us * 1e-6) : Infinity,
        };
    }
}
