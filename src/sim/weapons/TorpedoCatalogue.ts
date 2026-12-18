import variants from '../../../data/torpedoVariants.json';
import { checkOneOf, checkShape, dataError } from '../data';
import { eTubeSize } from '../ship/enums';
import { TORPEDOES, TORPEDO_SIZES, TORPEDO_TYPES, validateRound, type TorpedoBlueprint, type TorpedoType } from './torpedoBlueprints';

type FittedSize = Exclude<eTubeSize, eTubeSize.None>;
type SizeSpec = Readonly<(typeof TORPEDO_SIZES)[FittedSize]>;

/** Stocks count families. A fitted size selects one shared model for loading, flight and display. */
export class TorpedoCatalogue
{
    private static readonly File = 'torpedoVariants.json';
    private static readonly Variants = TorpedoCatalogue.ReadVariants();

    private constructor() {}

    public static Size(size: FittedSize): SizeSpec
    {
        return TORPEDO_SIZES[size];
    }

    public static Get(type: TorpedoType, size: eTubeSize): TorpedoBlueprint
    {
        if (size === eTubeSize.Standard) return TORPEDOES[type];
        const spec = TorpedoCatalogue.Variants.get(size)?.get(type);
        if (!spec) dataError(TorpedoCatalogue.File, type, `no fitted model for size ${size}`);
        return spec;
    }

    public static ForRound(round: { readonly type: TorpedoType; readonly size: eTubeSize }): TorpedoBlueprint
    {
        return TorpedoCatalogue.Get(round.type, round.size);
    }

    private static ReadVariants(): ReadonlyMap<eTubeSize, ReadonlyMap<TorpedoType, TorpedoBlueprint>>
    {
        const bySize = new Map<eTubeSize, Map<TorpedoType, TorpedoBlueprint>>();
        const file = TorpedoCatalogue.File;
        const codes = new Set(TORPEDO_TYPES.map(type => TORPEDOES[type].code));
        checkShape(file, variants, {
            family: '', size: 0, code: '', name: '',
            motor: { cruise_kms: 0 },
            warhead: { damage: 0, fragmentRadius_km: 0 },
        });
        for (const [id, entry] of Object.entries(variants))
        {
            const { size, family, ...model } = entry;
            const type = checkOneOf(file, `${id}.family`, family, TORPEDO_TYPES);
            const base = TORPEDOES[type];
            if (size !== eTubeSize.Medium && size !== eTubeSize.Heavy) dataError(file, `${id}.size`, 'invalid tier');
            if (!model.code || codes.has(model.code)) dataError(file, `${id}.code`, 'expected a unique code');
            codes.add(model.code);
            const { fullMass_kg, linearScale } = TorpedoCatalogue.Size(size);
            const spec: TorpedoBlueprint = {
                ...base, ...model, id, fullMass_kg,
                dryMass_kg: Math.round(base.dryMass_kg * fullMass_kg / base.fullMass_kg),
                motor: { ...base.motor, ...model.motor, accel_kms2: base.motor.accel_kms2 / linearScale },
            };
            validateRound(file, id, spec);
            const group = bySize.get(size) ?? new Map<TorpedoType, TorpedoBlueprint>();
            if (group.has(type)) dataError(file, id, 'duplicate family and size');
            group.set(type, Object.freeze(spec));
            bySize.set(size, group);
        }
        for (const size of [eTubeSize.Medium, eTubeSize.Heavy])
        {
            if (bySize.get(size)?.size !== TORPEDO_TYPES.length) dataError(file, String(size), 'incomplete family selection');
        }
        return bySize;
    }
}
