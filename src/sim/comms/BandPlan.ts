import comms from '../../../data/comms.json';
import unitModels from '../../../data/unitModels.json';
import { checkShape, dataError, freezeData } from '../data';
import type { IEmission } from '../sensors/signals/Emission';
import { eSide } from '../ship/enums';
import { eCommsNet } from './enums';

/** A transmitter's burst and the message it carries. */
export interface TransmitterModel
{
    /** Peak power of one burst, kW, and its length, ms. */
    readonly burstPower_kW: number;
    readonly burst_ms: number;
    /** Antenna gain, dBi: omnidirectional on a ship. */
    readonly gain_dBi: number;
    /** One message, coded, bits; the Eb/N0 its decoder needs and the margin on top, dB. */
    readonly message_bits: number;
    readonly ebN0_dB: number;
    readonly margin_dB: number;
}

/** The SOS beacon (`comms.json` `beacon`): it repeats its call every `repeat_s`. */
export interface BeaconModel extends TransmitterModel
{
    readonly repeat_s: number;
}

/** A terminal model's radio (`comms.json` `terminals`). */
export interface TerminalModel extends TransmitterModel
{
    /** Receiver system noise temperature, K. */
    readonly noiseTemperature_K: number;
    /** The receiver's always-on leak on its net's channel, W EIRP. */
    readonly leak_W: number;
    /** The routine report period, s. */
    readonly minInterval_s: number;
}

/** A base's receiver (`comms.json` `station`). */
export interface StationReceiver
{
    readonly gain_dBi: number;
    readonly noiseTemperature_K: number;
}

const FILE = 'comms.json';
const Data = freezeData(comms);
const Nets = Data.nets as Readonly<Record<string, readonly number[]>>;

/**
 * The communications band plan: each fleet and the civil traffic have a
 * block of channels; the first channel of a block carries its reports, the others are reserved for
 * base and command links. One distress channel is shared by all.
 */
export class BandPlan
{
    public static readonly ChannelWidth_MHz: number = Data.channelWidth_MHz;
    public static readonly Distress_GHz: number = Data.distress_GHz;
    public static readonly Station: StationReceiver = Data.station;
    public static readonly Beacon: BeaconModel = Data.beacon;

    /** Reject a band plan with an unknown or empty net, a channel outside the block, or overlapping channels. */
    public static Check(data: typeof comms): void
    {
        checkShape(FILE, { block: data.block }, { low_GHz: 0, high_GHz: 0 });
        checkShape(FILE, { station: data.station }, { gain_dBi: 0, noiseTemperature_K: 0 });
        checkShape(FILE, { beacon: data.beacon }, { burstPower_kW: 0, burst_ms: 0, gain_dBi: 0, message_bits: 0, ebN0_dB: 0, margin_dB: 0, repeat_s: 0 });
        if (![data.beacon.burstPower_kW, data.beacon.burst_ms, data.beacon.message_bits, data.beacon.repeat_s].every((value) => Number.isFinite(value) && value > 0))
            dataError(FILE, 'beacon', 'expected positive radio ratings and a positive repeat period');
        checkShape(FILE, data.terminals, {
            burstPower_kW: 0, burst_ms: 0, gain_dBi: 0, noiseTemperature_K: 0, message_bits: 0, ebN0_dB: 0, margin_dB: 0, leak_W: 0, minInterval_s: 0,
        });
        const nets = data.nets as Readonly<Record<string, readonly number[]>>;
        for (const key of Object.keys(nets))
        {
            if (!(Object.values(eCommsNet) as string[]).includes(key)) dataError(FILE, `nets.${key}`, 'unknown net');
        }
        for (const net of Object.values(eCommsNet))
        {
            if (!Array.isArray(nets[net]) || nets[net].length === 0) dataError(FILE, `nets.${net}`, 'expected at least one channel');
        }
        const half_GHz = data.channelWidth_MHz / 2_000;
        if (!(half_GHz > 0) || !(data.block.low_GHz < data.block.high_GHz)) dataError(FILE, 'block', 'expected a positive channel width inside a block');
        const centres = [...Object.values(nets).flat(), data.distress_GHz].sort((a, b) => a - b);
        for (const [index, centre] of centres.entries())
        {
            if (!(centre - half_GHz >= data.block.low_GHz - 1e-9 && centre + half_GHz <= data.block.high_GHz + 1e-9))
                dataError(FILE, 'nets', `channel ${centre} GHz lies outside the block`);
            if (index > 0 && centre - centres[index - 1] < 2 * half_GHz - 1e-9)
                dataError(FILE, 'nets', `channels ${centres[index - 1]} and ${centre} GHz overlap`);
        }
        for (const [id, model] of Object.entries(data.terminals) as [string, TerminalModel][])
        {
            const values = [model.burstPower_kW, model.burst_ms, model.noiseTemperature_K, model.message_bits, model.minInterval_s];
            if (!values.every((value) => Number.isFinite(value) && value > 0) || !(model.leak_W >= 0))
                dataError(FILE, `terminals.${id}`, 'expected positive radio ratings and a non-negative leak');
        }
        for (const id of Object.keys(unitModels.comms))
        {
            if (!(id in data.terminals)) dataError(FILE, `terminals.${id}`, 'missing the radio of a unitModels.json comms model');
        }
    }

    private static readonly Leaks: ReadonlyMap<eCommsNet, Readonly<IEmission>> = new Map(Object.values(eCommsNet).map((net) =>
        [net, Object.freeze({ band_GHz: Nets[net][0], prf_kHz: 0, pulse_us: 0, draw_MW: 0 })]));
    private static readonly DistressCarrier: Readonly<IEmission> = Object.freeze({ band_GHz: Data.distress_GHz, prf_kHz: 0, pulse_us: 0, draw_MW: 0 });
    /** A burst is one continuous spread carrier for the message's length: no pulse train. */
    private static readonly Bursts: ReadonlyMap<eCommsNet, Readonly<IEmission>> = new Map(Object.values(eCommsNet).map((net) =>
        [net, Object.freeze({ band_GHz: Nets[net][0], prf_kHz: 0, pulse_us: 0, draw_MW: 0 })]));

    /** The net a side's ships report on: civilians use the open civil net. */
    public static NetOf(side: eSide): eCommsNet
    {
        switch (side)
        {
            case eSide.Blue: return eCommsNet.MartianRepublic;
            case eSide.Red: return eCommsNet.SolarEmpire;
            case eSide.Neutral: return eCommsNet.Civil;
        }
    }

    /** A net's channel centres, GHz, the reporting channel first. */
    public static Channels(net: eCommsNet): readonly number[]
    {
        return Nets[net];
    }

    /** The channel a net reports on, GHz. */
    public static NetBand_GHz(net: eCommsNet): number
    {
        return Nets[net][0];
    }

    public static Terminal(modelId: string): TerminalModel
    {
        return (Data.terminals as Readonly<Record<string, TerminalModel>>)[modelId] ?? dataError(FILE, `terminals.${modelId}`, 'unknown terminal model');
    }

    /** The tone a net's terminals leak, as the classifier models it. */
    public static LeakEmission(net: eCommsNet): Readonly<IEmission>
    {
        return BandPlan.Leaks.get(net)!;
    }

    public static LeakEmissions(): readonly Readonly<IEmission>[]
    {
        return [...BandPlan.Leaks.values()];
    }

    /** The carrier a net's message bursts are heard on, as the classifier models it. */
    public static BurstEmission(net: eCommsNet): Readonly<IEmission>
    {
        return BandPlan.Bursts.get(net)!;
    }

    public static BurstEmissions(): readonly Readonly<IEmission>[]
    {
        return [...BandPlan.Bursts.values()];
    }

    /** The carrier SOS calls are heard on. */
    public static DistressEmission(): Readonly<IEmission>
    {
        return BandPlan.DistressCarrier;
    }

    /** Every terminal model's burst, W EIRP, for the classifier's power spans. */
    public static BurstEirps_W(): readonly number[]
    {
        return Object.values(Data.terminals as Readonly<Record<string, TerminalModel>>).map((model) => model.burstPower_kW * 1_000 * 10 ** (model.gain_dBi / 10));
    }

    /** Every terminal model's leak, W EIRP, for the classifier's power spans. */
    public static LeakPowers_W(): readonly number[]
    {
        return Object.values(Data.terminals as Readonly<Record<string, TerminalModel>>).map((model) => model.leak_W);
    }
}

BandPlan.Check(Data);
