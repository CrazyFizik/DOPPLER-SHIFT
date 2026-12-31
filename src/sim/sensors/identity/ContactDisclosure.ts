import type { eShipRank, eSide } from '../../ship/enums';
import { SHIP_TYPES, type IffReply } from '../../ship/registry';
import { CmsTuning } from '../units/CmsTuning';
import { eCategory, eTrackStatus } from '../enums';
import type { IObservation } from '../Observation';
import { ContactAffiliation } from '../picture/ContactAffiliation';
import type { ContactRecord } from '../picture/ContactRecord';
import { IdentityCatalogue } from './IdentityCatalogue';

/** Private to the confirmation pass. A registration is never an authenticated reply. */
export type Registration = (source: number) => IffReply | undefined;

/** Only the disclosed facts survive, with no object reference or hidden profile. */
export interface IConfirmedIdentity
{
    readonly Category: eCategory;
    readonly Rank?: eShipRank;
    readonly Type?: string;
    readonly Project?: string;
    readonly Operator?: eSide;
    readonly Individual?: IffReply;
    readonly At: number;
}

/** Quality-dependent identification, after instrumental inference and before IFF. */
export class ContactDisclosure
{
    private constructor() {}

    public static Confirm(previous: IConfirmedIdentity | undefined, record: ContactRecord, looks: readonly IObservation[],
        time: number, registration: Registration): IConfirmedIdentity | undefined
    {
        const level = CmsTuning.Confirmation;
        const q = record.quality;
        if (q === undefined || q < level.Category || !record.pos || record.lastRange !== time
            || record.status !== eTrackStatus.Confirmed || record.nContacts !== 1) return previous;
        if (previous && (previous.Category !== eCategory.Vessel || previous.Individual)) return previous;
        const look = looks.find(item => item.Time === time && item.Range_km !== null && item.Profile
            && item.Profile.Unit === item.Source && !item.Absorbed && !item.Plot?.ghost);
        if (!look?.Profile) return previous;
        const profile = IdentityCatalogue.Shared.Entries[look.Profile.Index];
        const category = profile?.category;
        if (!category) return previous;
        // A decoy passes for a ship until a ship would have given its name.
        if (category === eCategory.Decoy && q < level.Registration) return previous;
        if (category !== eCategory.Vessel) return { Category: category, At: time };

        const rank = q >= level.Rank ? profile.rank : previous?.Rank;
        const type = q >= level.Type && profile.ShipType ? SHIP_TYPES[profile.ShipType].name : previous?.Type;
        const project = q >= level.Project ? profile.ShipClass : previous?.Project;
        const individual = q >= level.Registration ? registration(look.Profile.Unit) : undefined;
        if (previous && rank === previous.Rank && type === previous.Type && project === previous.Project && !individual) return previous;
        return { Category: category, Rank: rank, Type: type, Project: project, Individual: individual, At: time };
    }

    /** Only earned facts persist. Hypotheses and radio claims remain revisable. */
    public static Remember(r: ContactRecord): IConfirmedIdentity | undefined
    {
        if (!r.categorySure || !r.category) return undefined;
        return {
            Category: r.category,
            Rank: r.rankSure ? r.rankGuess : undefined,
            Type: r.classSure ? r.classGuess : undefined,
            Project: r.designSure ? r.designGuess : undefined,
            Operator: r.sideSure ? r.idSide : undefined,
            Individual: r.hullSure ? r.hull : undefined,
            At: r.hullObservedAt ?? r.lastUpdate,
        };
    }

    public static Apply(facts: IConfirmedIdentity, r: ContactRecord, observer: eSide): void
    {
        const categoryChanged = r.category !== facts.Category;
        const rankChanged = categoryChanged || facts.Rank !== undefined && r.rankGuess !== facts.Rank;
        const typeChanged = rankChanged || facts.Type !== undefined && r.classGuess !== facts.Type;
        const projectChanged = typeChanged || facts.Project !== undefined && r.designGuess !== facts.Project;
        // A changed parent invalidates its dependants. Compatible early evidence stays useful.
        if (projectChanged)
        {
            r.hull = r.hullObservedAt = r.pennantGuess = r.idSide = r.designGuess = undefined;
            r.sideSure = r.hullSure = r.designSure = false;
        }
        if (typeChanged)
        {
            r.classGuess = undefined;
            r.classSure = false;
        }
        if (rankChanged)
        {
            r.rankGuess = undefined;
            r.rankSure = false;
        }
        r.category = facts.Category;
        r.categorySure = true;
        if (facts.Rank)
        {
            r.rankGuess = facts.Rank;
            r.rankSure = true;
        }
        if (facts.Type)
        {
            r.classGuess = facts.Type;
            r.classSure = true;
        }
        if (facts.Project)
        {
            r.designGuess = facts.Project;
            r.designSure = true;
        }
        if (facts.Operator !== undefined)
        {
            r.idSide = facts.Operator;
            r.sideSure = true;
        }
        if (facts.Individual)
        {
            r.hull = facts.Individual;
            r.hullSure = true;
            r.hullObservedAt = facts.At;
            r.idSide = facts.Individual.side;
            r.sideSure = true;
        }
        r.identity = ContactAffiliation.Estimate(observer, r.idSide, r.sideSure);
    }
}
