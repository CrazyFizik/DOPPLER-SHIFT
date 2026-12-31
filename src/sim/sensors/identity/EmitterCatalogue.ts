import { BandPlan } from '../../comms/BandPlan';
import { TORPEDOES, TORPEDO_TYPES } from '../../weapons/catalog/TorpedoCatalogue';
import { Emission, type IEmission, type IEmitterEstimate } from '../signals/Emission';
import { RadarBlueprints } from '../catalog/RadarBlueprints';
import { SensorTuning } from '../SensorTuning';
import { eSide } from '../../ship/enums';
import { eEmitterKind } from '../enums';

type PulseModels = Partial<Record<eEmitterKind, Map<IEmission, string>>>;

/** Match intercepted pulse trains to named equipment and fleet transmission modes. */
export class EmitterCatalogue
{
    private constructor() {}

    private static _models?: PulseModels;

    /** Build on first use after equipment validation. Broadband noise and CW tones have no pulse label. */
    private static Build(): PulseModels
    {
        const radar = new Map<IEmission, string>();
        const control = new Map<IEmission, string>();
        const iff = new Map<IEmission, string>();
        const seekers = new Map<IEmission, string>();
        for (const set of Object.values(RadarBlueprints.Search)) radar.set(set.emission, `${set.name} set`);
        for (const set of Object.values(RadarBlueprints.FireControl))
        {
            if (set.emission.prf_kHz > 0) control.set(set.emission, `fire control ${set.name}`);
        }
        for (const [side, mode] of Object.entries(SensorTuning.iff.interrogator)) iff.set(mode, `${side} IFF mode`);
        for (const type of TORPEDO_TYPES)
        {
            const round = TORPEDOES[type];
            if (round.seeker.active) seekers.set(round.seeker.active.emission, `${round.code} seeker`);
        }
        return {
            [eEmitterKind.Radar]: radar,
            [eEmitterKind.FireControl]: control,
            [eEmitterKind.Iff]: iff,
            [eEmitterKind.Transponder]: new Map([[SensorTuning.iff.transponder, 'transponder']]),
            [eEmitterKind.Seeker]: seekers,
        };
    }

    /** A uniquely resolved fleet pattern can suggest an operator. Open traffic cannot. */
    public static RadioHint(lines: readonly IEmitterEstimate[] | undefined): eSide | undefined
    {
        let hint: eSide | undefined;
        for (const line of lines ?? [])
        {
            if (line.kind !== eEmitterKind.Iff && line.kind !== eEmitterKind.Datalink) continue;
            const matches = Object.values(eSide).filter(side =>
            {
                const mode = line.kind === eEmitterKind.Iff ? SensorTuning.iff.interrogator[side]
                    : BandPlan.BurstEmission(BandPlan.NetOf(side));
                return Emission.ModelDistance(line, mode) <= SensorTuning.esm.paramGate;
            });
            if (matches.length !== 1) continue;
            const [side] = matches;
            if (line.kind === eEmitterKind.Datalink && side === eSide.Neutral) continue;
            if (hint && hint !== side) return undefined;
            hint = side;
        }
        return hint;
    }

    /** Show the measured waveform and the closest compatible named model. */
    public static Describe(estimate: IEmitterEstimate): string
    {
        const kind = estimate.kind.toUpperCase();
        if (estimate.prf_kHz === 0)
        {
            const signal = estimate.kind === eEmitterKind.Equipment ? 'tone' : 'noise';
            return `${kind} ${estimate.carrier_GHz.toFixed(3)} GHz ${signal}`;
        }
        const models = (EmitterCatalogue._models ??= EmitterCatalogue.Build())[estimate.kind];
        let name: string | undefined;
        let distance: number = SensorTuning.esm.paramGate;
        for (const [model, label] of models ?? [])
        {
            const d = Emission.ModelDistance(estimate, model);
            if (d <= distance)
            {
                name = label;
                distance = d;
            }
        }
        return `${kind} ${estimate.prf_kHz.toFixed(2)} kHz / ${estimate.pulse_us.toFixed(1)} µs${name ? ` → ${name}` : ''}`;
    }
}
