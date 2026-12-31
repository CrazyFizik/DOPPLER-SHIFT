// The setting's corporations. Code keys each corporation by its concept name (eCorporation); the
// game shows the official name, and the faction the corporation serves, from data/corporations.json.
import corporations from '../../data/corporations.json';
import { checkOneOf, checkShape, dataError, freezeData } from './data';
import { eCorporation, eFaction } from './ship/enums';

/** How the game names a corporation, and whom it serves. */
export interface CorporationEntry {
  /** The official name. */
  readonly name: string;
  /** The faction the corporation serves now. */
  readonly faction: eFaction;
  /** Stands before the names of its ships; empty for none. */
  readonly prefix: string;
}

const ENTRY_SHAPE = { name: '', faction: '', prefix: '' };
const CORPORATION_KEYS = Object.values(eCorporation);
const FACTION_KEYS = Object.values(eFaction);

/** Every corporation, keyed by concept name. */
export const CORPORATIONS: Readonly<Record<eCorporation, CorporationEntry>> = (() => {
  const raw = corporations.corporations as Readonly<Record<string, { readonly faction: string }>>;
  for (const key of Object.keys(raw)) checkOneOf('corporations.json', `corporations.${key}`, key, CORPORATION_KEYS);
  for (const key of CORPORATION_KEYS) if (!Object.hasOwn(raw, key)) dataError('corporations.json', `corporations.${key}`, 'missing');
  checkShape('corporations.json', raw, ENTRY_SHAPE);
  for (const [key, entry] of Object.entries(raw)) checkOneOf('corporations.json', `corporations.${key}.faction`, entry.faction, FACTION_KEYS);
  return freezeData({ ...raw } as unknown as Record<eCorporation, CorporationEntry>);
})();

/** Each faction's major corporation, its face in the economy; Independent has none. */
export const MAJOR_CORPORATION: Readonly<Partial<Record<eFaction, eCorporation>>> = freezeData({
  [eFaction.SolarEmpire]: eCorporation.VestalTrust,
  [eFaction.MartianRepublic]: eCorporation.MartianCorporation,
  [eFaction.TradeUnion]: eCorporation.SeleneGroup,
  [eFaction.VenusTechnate]: eCorporation.LomonosovInstitute,
  [eFaction.SpacePirates]: eCorporation.SpacePirates,
} satisfies Record<Exclude<eFaction, eFaction.Independent>, eCorporation>);
