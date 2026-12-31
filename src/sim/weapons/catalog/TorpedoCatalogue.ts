import sizes from '../../../../data/torpedoSizes.json';
import variants from '../../../../data/torpedoVariants.json';
import { checkOneOf, checkShape, dataError, freezeData } from '../../data';
import { eRoundFormat } from '../enums';
import { eTubeSize } from '../../ship/enums';
import { TorpedoAssembly } from './TorpedoAssembly';
import type { TorpedoBlueprint, TorpedoType } from './TorpedoBlueprint';
import { ROUND_PLANS, resolveParts, type RoundPlan } from './torpedoParts';

/** Numeric keys are space costs. All families share one size table and reference fit. */
function ReadSizes(): Readonly<typeof sizes>
{
    const sizeFile = 'torpedoSizes.json';
    const fits = [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy] as const;
    checkShape(sizeFile, sizes, { code: '', linearScale: 0, fullMass_kg: 0, structure_kg: 0 });
    if (Object.keys(sizes).length !== fits.length) dataError(sizeFile, 'sizes', 'expected one entry per fitted size');
    for (const [index, fit] of fits.entries())
    {
        const entry = sizes[fit];
        if (!entry || entry.code !== `S${index + 1}`) dataError(sizeFile, String(fit), 'missing size or incorrect size label');
        const previous = index > 0 ? sizes[fits[index - 1]] : undefined;
        if (!Number.isFinite(entry.linearScale) || (previous ? entry.linearScale <= previous.linearScale : entry.linearScale !== 1))
            dataError(sizeFile, `${fit}.linearScale`, 'expected increasing scale from a unit baseline');
        if (!Number.isSafeInteger(entry.fullMass_kg) || entry.fullMass_kg <= (previous?.fullMass_kg ?? 0))
            dataError(sizeFile, `${fit}.fullMass_kg`, 'expected increasing whole kilograms');
    }
    return freezeData(sizes);
}

export const TORPEDO_SIZES = ReadSizes();
export const TORPEDO_TYPES = Object.freeze(Object.keys(ROUND_PLANS) as TorpedoType[]);
const Assembly = new TorpedoAssembly(resolveParts('torpedoes.json', 'sarh', ROUND_PLANS.sarh, TORPEDO_SIZES[eTubeSize.Standard]));

function AssembleRound(file: string, id: string, plan: RoundPlan, size: Exclude<eTubeSize, eTubeSize.None>): TorpedoBlueprint
{
    const parts = resolveParts(file, id, plan, TORPEDO_SIZES[size]);
    const { code, name, ir, rcs } = plan;
    const spec = { id, code, name, ir, rcs, ...Assembly.Assemble(parts) };
    TorpedoAssembly.Validate(file, id, spec);
    return freezeData(spec);
}

/** Standard models for reference values. Use Get or ForRound for an installed size. */
export const TORPEDOES = Object.freeze(Object.fromEntries(TORPEDO_TYPES.map(id => [
    id, AssembleRound('torpedoes.json', id, ROUND_PLANS[id], eTubeSize.Standard),
]))) as Readonly<Record<TorpedoType, TorpedoBlueprint>>;

type FittedSize = Exclude<eTubeSize, eTubeSize.None>;
type SizeSpec = Readonly<(typeof TORPEDO_SIZES)[FittedSize]>;

/** Stocks count families. A fitted size selects one shared model for loading, flight and display. */
export class TorpedoCatalogue
{
    private static readonly File = 'torpedoVariants.json';
    private static readonly Variants = TorpedoCatalogue.ReadVariants();

    private constructor() {}

    /** Interpret a family once at the save boundary. A current receiver mode cannot identify the fit. */
    public static SavedFamily(type: TorpedoType, format?: eRoundFormat): TorpedoType
    {
        if (!TORPEDO_TYPES.includes(type)) throw new RangeError('Unknown saved torpedo family');
        if (format === undefined && type === 'sarh') throw new RangeError('Ambiguous SARH save format');
        if (format === eRoundFormat.Combined && type === 'sarh') return 'dual';
        if (format === eRoundFormat.Combined && type === 'dual'
            || format !== undefined && format !== eRoundFormat.Combined && format !== eRoundFormat.Split)
            throw new RangeError('Invalid torpedo save format');
        return type;
    }

    public static Size(size: FittedSize): SizeSpec
    {
        return TORPEDO_SIZES[size];
    }

    public static Get(type: TorpedoType, size: eTubeSize): TorpedoBlueprint
    {
        if (size === eTubeSize.Standard && Object.hasOwn(TORPEDOES, type)) return TORPEDOES[type];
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
            motor: '', tank: '', warhead: '',
        }, ['approachFraction', 'seeker']);
        for (const [id, entry] of Object.entries(variants))
        {
            const { size, family, ...model } = entry;
            const type = checkOneOf(file, `${id}.family`, family, TORPEDO_TYPES);
            if (size !== eTubeSize.Medium && size !== eTubeSize.Heavy) dataError(file, `${id}.size`, 'invalid tier');
            if (!model.code || codes.has(model.code)) dataError(file, `${id}.code`, 'expected a unique code');
            codes.add(model.code);
            if ('seeker' in model && (typeof model.seeker !== 'string' || !model.seeker || !ROUND_PLANS[type].seeker))
                dataError(file, `${id}.seeker`, 'expected a replacement for a fitted seeker');
            const spec = AssembleRound(file, id, { ...ROUND_PLANS[type], ...model }, size);
            const group = bySize.get(size) ?? new Map<TorpedoType, TorpedoBlueprint>();
            if (group.has(type)) dataError(file, id, 'duplicate family and size');
            group.set(type, spec);
            bySize.set(size, group);
        }
        for (const size of [eTubeSize.Medium, eTubeSize.Heavy])
        {
            if (bySize.get(size)?.size !== TORPEDO_TYPES.length) dataError(file, String(size), 'incomplete family selection');
        }
        return bySize;
    }
}
