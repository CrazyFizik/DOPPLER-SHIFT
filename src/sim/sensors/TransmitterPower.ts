/**
 * A transmitter's power arithmetic: the duty cycle of its pulses, the average RF output the radar
 * equation integrates, and the electrical draw that output costs the ship's bus and radiators.
 * Pure formulas with no imports, so the tuning tables can derive their own draws from them.
 */
export class TransmitterPower
{
    /** Duty cycle PRF·τ of a pulse pattern; 1 for a continuous (CW or noise) transmitter. */
    public static DutyCycle(prf_kHz: number, pulse_us: number): number
    {
        const duty = prf_kHz * 1e3 * pulse_us * 1e-6;
        return duty > 0 ? Math.min(1, duty) : 1;
    }

    /** Average RF output, kW: the peak over the duty cycle. Data quote the peak. */
    public static Average_kW(peak_kW: number, prf_kHz: number, pulse_us: number): number
    {
        return peak_kW * TransmitterPower.DutyCycle(prf_kHz, pulse_us);
    }

    /**
     * Electrical draw, MW: the average RF output over the transmitter's efficiency, plus the set's
     * hotel load (receivers, processors, cooling). No output: the hotel load alone.
     */
    public static Draw_MW(average_kW: number, efficiency: number, hotel_kW: number): number
    {
        if (!(efficiency > 0 && efficiency <= 1) || !(hotel_kW >= 0))
        {
            throw new Error('a transmitter needs an efficiency in (0, 1] and a non-negative hotel load');
        }
        return ((average_kW > 0 ? average_kW / efficiency : 0) + hotel_kW) / 1000;
    }
}
