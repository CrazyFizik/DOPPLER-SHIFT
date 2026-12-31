import { ChannelPlan, type IDesignSpectrum } from './ChannelPlan';
import { Detection } from './signals/Detection';
import { SensorTuning } from './SensorTuning';

/**
 * A contact's heard leakage spectrum, its peak memory: per channel, a heard
 * mark and the sample with the highest SNR, replaced only by a sample of higher SNR and kept while
 * the contact lives. The highest-SNR sample has the smallest level error.
 */
export interface IHeardSpectrum
{
    readonly Mask: Uint32Array;
    /** 10·log10 of the held sample's SNR, dB; range cancels in the differences. */
    readonly Level_dB: Float32Array;
    readonly Snr: Float32Array;
}

const LnSqrtTwoPi = 0.5 * Math.log(2 * Math.PI);

/**
 * Matching a heard leakage spectrum against a design's. Relative levels do not depend on range, so the spectrum's shape names a design at
 * any distance where enough lines are heard. Loops run over set mask bits only.
 */
export class SpectrumMatch
{
    public static Create(): IHeardSpectrum
    {
        return { Mask: new Uint32Array(2), Level_dB: new Float32Array(ChannelPlan.Channels), Snr: new Float32Array(ChannelPlan.Channels) };
    }

    /** Record a heard line; a channel keeps its highest-SNR sample. */
    public static Hear(heard: IHeardSpectrum, band_GHz: number, snr: number): boolean
    {
        if (!(snr > 0)) return false;
        const channel = ChannelPlan.ChannelOf(band_GHz);
        if (ChannelPlan.Has(heard.Mask, channel) && heard.Snr[channel] >= Math.fround(snr)) return false;
        ChannelPlan.Set(heard.Mask, channel);
        heard.Snr[channel] = snr;
        heard.Level_dB[channel] = 10 * Math.log10(snr);
        return true;
    }

    public static Empty(heard: IHeardSpectrum): boolean
    {
        return heard.Mask[0] === 0 && heard.Mask[1] === 0;
    }

    /**
     * ln L(design): a Gaussian in the level difference for each channel heard and expected, scaled
     * at the strongest heard channel the design also has; ln(1 − Pd) for each expected line not
     * heard; ln ε for each heard line the design does not explain.
     */
    public static Likelihood(design: IDesignSpectrum, heard: IHeardSpectrum, snrThreshold: number): number
    {
        const spectrum = SensorTuning.classifier.spectrum;
        let result = 0;
        let reference = -1;
        for (let word = 0; word < 2; word++)
        {
            result += ChannelPlan.Popcount(heard.Mask[word] & ~design.Mask[word]) * Math.log(SensorTuning.classifier.epsilon.esm);
            let both = heard.Mask[word] & design.Mask[word];
            while (both !== 0)
            {
                const bit = both & -both;
                both ^= bit;
                const channel = word * 32 + 31 - Math.clz32(bit);
                if (reference < 0 || heard.Snr[channel] > heard.Snr[reference]) reference = channel;
            }
        }
        if (reference < 0) return result;
        const heardRef = heard.Level_dB[reference];
        const designRef = design.Level_dB[reference];
        const snrRef = heard.Snr[reference];
        for (let word = 0; word < 2; word++)
        {
            let expected = design.Mask[word];
            while (expected !== 0)
            {
                const bit = expected & -expected;
                expected ^= bit;
                const channel = word * 32 + 31 - Math.clz32(bit);
                const snr = snrRef * 10 ** ((design.Level_dB[channel] - designRef) / 10);
                if ((heard.Mask[word] & bit) !== 0)
                {
                    if (channel === reference) continue;
                    const sigma = Math.hypot(spectrum.unit_dB, 4.34 / Math.sqrt(snr));
                    const z = (heard.Level_dB[channel] - heardRef - (design.Level_dB[channel] - designRef)) / sigma;
                    result += -0.5 * z * z - Math.log(sigma) - LnSqrtTwoPi;
                }
                else
                {
                    result += Detection.LogNormalCdf(snrThreshold - snr);
                }
            }
        }
        return result;
    }
}
