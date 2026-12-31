/** An infrared receiver's pass band, µm. */
export interface IInfraredPassBand
{
    readonly Low_um: number;
    readonly High_um: number;
}

/**
 * How much of a thermal source an infrared receiver's band collects. A source radiates as a grey
 * body at its colour temperature; the share of that power inside a band is Planck's law integrated
 * over the band, from the series for the blackbody fraction below a wavelength (Siegel & Howell,
 * Thermal Radiation Heat Transfer, the F(0→λT) function).
 */
export class InfraredBand
{
    /** Second radiation constant hc/k, µm·K. */
    private static readonly C2 = 14_387.77;
    private static readonly Memo = new Map<string, number>();

    /** The share of a blackbody's power at temperature `T` radiated inside the band. */
    public static Fraction(temperature_K: number, band: IInfraredPassBand): number
    {
        const key = `${temperature_K}|${band.Low_um}|${band.High_um}`;
        let fraction = InfraredBand.Memo.get(key);
        if (fraction === undefined)
        {
            fraction = InfraredBand.Below(band.High_um, temperature_K) - InfraredBand.Below(band.Low_um, temperature_K);
            InfraredBand.Memo.set(key, fraction);
        }
        return fraction;
    }

    /**
     * A receiver's response to a source at temperature `T`, relative to the reference band in which
     * the signatures are calibrated: the share of the source's power in its band over the share in
     * the reference band, divided by its band noise. A background-limited detector's noise grows as
     * the square root of the photon flux it collects, so as √(Δλ / Δλ_ref) for a flat background.
     */
    public static Response(temperature_K: number, band: IInfraredPassBand, reference: IInfraredPassBand): number
    {
        const signal = InfraredBand.Fraction(temperature_K, band) / InfraredBand.Fraction(temperature_K, reference);
        const noise = Math.sqrt((band.High_um - band.Low_um) / (reference.High_um - reference.Low_um));
        return signal / noise;
    }

    /** The share of a blackbody's power at wavelengths below `wavelength_um`. */
    private static Below(wavelength_um: number, temperature_K: number): number
    {
        const x = InfraredBand.C2 / (wavelength_um * temperature_K);
        let sum = 0;
        for (let n = 1; n <= 2_000; n++)
        {
            const term = Math.exp(-n * x) / n * (x ** 3 + 3 * x ** 2 / n + 6 * x / n ** 2 + 6 / n ** 3);
            sum += term;
            if (term < 1e-15 * sum) break;
        }
        return Math.min(1, 15 / Math.PI ** 4 * sum);
    }
}
