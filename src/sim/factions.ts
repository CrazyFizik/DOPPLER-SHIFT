// The setting's factions and parties. Code keys each faction by its concept name (eFaction); the
// game shows the official name from data/factions.json, which may change without touching code.
import factions from '../../data/factions.json';
import { checkOneOf, checkShape, dataError, freezeData } from './data';
import { eFaction, eParty, eSide } from './ship/enums';

/** How the game names a side. */
export interface FactionNames {
  /** The official name. */
  readonly name: string;
  /** Qualifies the side's fleets, ports and freight. */
  readonly adjective: string;
  /** Tags the side on bridge controls. */
  readonly label: string;
  /** Stands before the name of a commissioned warship; empty for none. */
  readonly prefix: string;
}

const NAMES_SHAPE: FactionNames = { name: '', adjective: '', label: '', prefix: '' };
const FACTION_KEYS = Object.values(eFaction);

/** Official names of every side, keyed by concept name. */
export const FACTIONS: Readonly<Record<eFaction, FactionNames>> = (() => {
  const raw = factions.factions as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(raw)) checkOneOf('factions.json', `factions.${key}`, key, FACTION_KEYS);
  for (const key of FACTION_KEYS) if (!Object.hasOwn(raw, key)) dataError('factions.json', `factions.${key}`, 'missing');
  checkShape('factions.json', raw, NAMES_SHAPE);
  return freezeData({ ...raw } as Record<eFaction, FactionNames>);
})();

/** Each party has one faction as its face; Independent has no party. */
export const FACTION_PARTY: Readonly<Partial<Record<eFaction, eParty>>> = freezeData({
  [eFaction.SolarEmpire]: eParty.BlueParty,
  [eFaction.MartianRepublic]: eParty.RedParty,
  [eFaction.TradeUnion]: eParty.GreenParty,
  [eFaction.VenusTechnate]: eParty.WhiteParty,
  [eFaction.SpacePirates]: eParty.BlackParty,
} satisfies Record<Exclude<eFaction, eFaction.Independent>, eParty>);

/** The faction that is a party's face. */
export function partyFaction(party: eParty): eFaction {
  for (const faction of Object.values(eFaction)) if (FACTION_PARTY[faction] === party) return faction;
  throw new Error(`party ${party} has no faction`);
}

/** The jam scenario's cast: which side of the setting each encounter side stands for. */
export const SIDE_FACTION = freezeData({
  [eSide.Blue]: eFaction.MartianRepublic,
  [eSide.Red]: eFaction.SolarEmpire,
  [eSide.Neutral]: eFaction.TradeUnion,
} satisfies Record<eSide, eFaction>);

/** The encounter side a faction stands on, or undefined when it has no part in the scenario. */
export function factionSide(faction: eFaction): eSide | undefined {
  for (const side of Object.values(eSide)) if (SIDE_FACTION[side] === faction) return side;
  return undefined;
}

/** The official names of the side an encounter side stands for. */
export function sideNames(side: eSide): FactionNames {
  return FACTIONS[SIDE_FACTION[side]];
}
