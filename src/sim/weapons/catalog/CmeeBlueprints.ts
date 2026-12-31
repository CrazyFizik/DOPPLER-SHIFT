import catalogue from '../../../../data/cmee.json';
import { checkShape, dataError, freezeData, withIds } from '../../data';

/** Installed mass includes all packs. Each charge produces one reflector and one flare. */
export interface ICmeeBlueprint
{
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly mass_t: number;
    readonly packs: number;
    readonly charges: number;
    readonly rcs_m2: number;
    readonly interval_s: number;
    readonly flareLife_s: number;
    readonly chaffLife_s: number;
    readonly eject_kms: number;
}

export function ReadCmeeBlueprints(raw: Record<string, Omit<ICmeeBlueprint, 'id'>>): Readonly<Record<string, ICmeeBlueprint>>
{
    checkShape('cmee.json', raw, catalogue.standard);
    for (const [key, model] of Object.entries(raw))
    {
        if (!model.name.trim() || !model.description.trim()) dataError('cmee.json', key, 'expected a name and description');
        for (const field of ['mass_t', 'rcs_m2', 'eject_kms'] as const)
            if (!Number.isFinite(model[field]) || model[field] <= 0) dataError('cmee.json', key + '.' + field, 'expected a positive rating');
        for (const field of ['packs', 'charges', 'interval_s', 'flareLife_s', 'chaffLife_s'] as const)
            if (!Number.isSafeInteger(model[field]) || model[field] <= 0) dataError('cmee.json', key + '.' + field, 'expected a positive whole number');
        if (model.chaffLife_s <= model.flareLife_s)
            dataError('cmee.json', key + '.chaffLife_s', 'the reflector must outlast its flare');
        if (model.charges < 4 || model.charges > 8 || model.charges % 2 !== 0)
            dataError('cmee.json', key + '.charges', 'expected four, six or eight charges split evenly between the sides');
    }
    return freezeData(withIds(raw));
}

export const CmeeBlueprints = ReadCmeeBlueprints(catalogue);
