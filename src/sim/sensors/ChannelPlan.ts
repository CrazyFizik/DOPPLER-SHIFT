/** One line of a spectrum: its frequency and its power at the receiver, any common unit. */
export interface ISpectrumLine
{
    readonly band_GHz: number;
    readonly power: number;
}

/** A design's leakage spectrum on the channel plan: which channels it has and their levels. */
export interface IDesignSpectrum
{
    /** Bit k set: the design has a line in channel k. Two 32-bit words. */
    readonly Mask: Uint32Array;
    /** Summed channel powers in the supplied units, for a comparison at a measured range. */
    readonly Power: Float64Array;
    /** Each channel's level, dB relative to the design's strongest line; NaN where it has none. */
    readonly Level_dB: Float32Array;
}

/**
 * The ESM channel plan: 64 channels spaced
 * evenly in the logarithm from 30 MHz to 30 GHz, about 11.6 % apart. Every equipment line in
 * `emSignatures.json` sits on a channel centre; a spectrum is a two-word mask and a level per channel.
 */
export class ChannelPlan
{
    public static readonly Channels = 64;
    public static readonly Low_GHz = 0.03;
    public static readonly High_GHz = 30;
    /** A line counts as on its channel's centre within this relative error (the data's 4 digits). */
    public static readonly CentreTolerance = 1e-3;
    private static readonly PerDecade = (ChannelPlan.Channels - 1) / Math.log10(ChannelPlan.High_GHz / ChannelPlan.Low_GHz);

    /** The channel a frequency falls in, clamped to the plan. */
    public static ChannelOf(band_GHz: number): number
    {
        const channel = Math.round(Math.log10(band_GHz / ChannelPlan.Low_GHz) * ChannelPlan.PerDecade);
        return Math.min(ChannelPlan.Channels - 1, Math.max(0, channel));
    }

    public static Centre_GHz(channel: number): number
    {
        return ChannelPlan.Low_GHz * 10 ** (channel / ChannelPlan.PerDecade);
    }

    /** Whether a frequency lies on a channel centre. */
    public static OnCentre(band_GHz: number): boolean
    {
        return Math.abs(band_GHz / ChannelPlan.Centre_GHz(ChannelPlan.ChannelOf(band_GHz)) - 1) <= ChannelPlan.CentreTolerance;
    }

    public static Has(mask: Uint32Array, channel: number): boolean
    {
        return (mask[channel >>> 5] & (1 << (channel & 31))) !== 0;
    }

    public static Set(mask: Uint32Array, channel: number): void
    {
        mask[channel >>> 5] |= 1 << (channel & 31);
    }

    /** Set bits in a 32-bit word. */
    public static Popcount(word: number): number
    {
        let x = word - ((word >>> 1) & 0x55555555);
        x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
        return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
    }

    /** A spectrum from its lines: powers in one channel add; levels are relative to the strongest channel. */
    public static Spectrum(lines: readonly ISpectrumLine[]): IDesignSpectrum
    {
        const power = new Float64Array(ChannelPlan.Channels);
        const mask = new Uint32Array(2);
        for (const line of lines)
        {
            if (!(line.power > 0)) continue;
            const channel = ChannelPlan.ChannelOf(line.band_GHz);
            power[channel] += line.power;
            ChannelPlan.Set(mask, channel);
        }
        const strongest = Math.max(...power);
        const level = new Float32Array(ChannelPlan.Channels).fill(NaN);
        for (let channel = 0; channel < ChannelPlan.Channels; channel++)
        {
            if (power[channel] > 0) level[channel] = 10 * Math.log10(power[channel] / strongest);
        }
        return { Mask: mask, Level_dB: level, Power: power };
    }
}
