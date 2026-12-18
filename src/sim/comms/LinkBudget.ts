import type { TransmitterModel } from './BandPlan';

/**
 * Whether a message gets through: the energy of one burst, spread over a
 * sphere and caught by the receiving antenna's effective area, must cover what the decoder needs,
 * the message's bits times the required Eb/N0 and margin times the receiver's noise density kT.
 * There is no relay: a receiver beyond the reach hears nothing it can decode.
 */
export class LinkBudget
{
    private static readonly Boltzmann_JK = 1.380649e-23;
    private static readonly Light_ms = 299_792_458;

    /** Energy one message needs at a receiver of noise temperature `noise_K`, J. */
    public static RequiredEnergy_J(model: TransmitterModel, noise_K: number): number
    {
        return model.message_bits * 10 ** ((model.ebN0_dB + model.margin_dB) / 10) * LinkBudget.Boltzmann_JK * noise_K;
    }

    /** Energy of one burst, J: kW times ms. */
    public static BurstEnergy_J(model: TransmitterModel): number
    {
        return model.burstPower_kW * model.burst_ms;
    }

    /** The farthest receiver of gain `receiverGain_dBi` and noise `receiverNoise_K` that decodes a burst on `band_GHz`, km. */
    public static Reach_km(model: TransmitterModel, band_GHz: number, receiverGain_dBi: number, receiverNoise_K: number): number
    {
        const wavelength_m = LinkBudget.Light_ms / (band_GHz * 1e9);
        const gains = 10 ** ((model.gain_dBi + receiverGain_dBi) / 10);
        const ratio = LinkBudget.BurstEnergy_J(model) * gains / LinkBudget.RequiredEnergy_J(model, receiverNoise_K);
        return wavelength_m / (4 * Math.PI) * Math.sqrt(ratio) / 1_000;
    }

    public static Delivers(model: TransmitterModel, band_GHz: number, distance_km: number, receiverGain_dBi: number, receiverNoise_K: number): boolean
    {
        return distance_km <= LinkBudget.Reach_km(model, band_GHz, receiverGain_dBi, receiverNoise_K);
    }
}
