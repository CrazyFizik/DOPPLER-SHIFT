// A ship draws a name from data/names.json using its registered mass and hull scale.
// The Imperial Fleet uses transliterated names (Gangut, Peresvet, Almaz).
// The Royal Fleet uses English names (HMS Victory, HMS Glory, HMS Emerald).
//   HeavyStarCruiser  battles, allegories      LightStarCruiser  legends, gods, gemstones, peoples
//   LargeStarShip     adjectives               MediumStarShip    adjectives
//   SmallStarShip     birds, animals, marine life, nature, insects, Slavic gods
//
// A NameRegistry hands out names without repeats: a random name from the pool, removed from it
// in O(1) (swap with the last, then pop: a Fisher–Yates draw). An exhausted pool starts over
// with a Roman numeral, as navies reuse a name: Victory II. A name is unique while it is issued,
// so it can key dictionaries; the registry maps each name to its ship.
import names from '../../data/names.json';
import { checkOneOf, dataError } from './data';
import { eHullType, eSizeTag, eNameStyle } from './ship/enums';

/** Name pools go by size tag. */
export type NameGroup = eSizeTag;
const TAGS = Object.values(eSizeTag);

/** The least registered mass of each tag above SmallStarShip, t (data/names.json floors_t). */
export const SIZE_FLOOR: Readonly<Record<Exclude<eSizeTag, eSizeTag.SmallStarShip>, number>> = names.floors_t;

/**
 * Each hull scale has its own mass thresholds. Both scales use the small-ship pool below
 * their first threshold.
 */
export function sizeTag(mass_t: number, hull: eHullType): eSizeTag {
  if (hull === eHullType.Starcruiser && mass_t >= SIZE_FLOOR[eSizeTag.HeavyStarCruiser]) return eSizeTag.HeavyStarCruiser;
  if (hull === eHullType.Starcruiser && mass_t >= SIZE_FLOOR[eSizeTag.LightStarCruiser]) return eSizeTag.LightStarCruiser;
  if (hull === eHullType.Starship && mass_t >= SIZE_FLOOR[eSizeTag.LargeStarShip]) return eSizeTag.LargeStarShip;
  if (hull === eHullType.Starship && mass_t >= SIZE_FLOOR[eSizeTag.MediumStarShip]) return eSizeTag.MediumStarShip;
  return eSizeTag.SmallStarShip;
}

/** [transliterated, English] pairs by size tag. */
export const SHIP_NAMES: Readonly<Record<NameGroup, readonly (readonly [string, string])[]>> = (() => {
  const groups = names.groups as Record<string, unknown>;
  for (const key of Object.keys(groups)) checkOneOf('names.json', `groups.${key}`, key, TAGS);
  for (const tag of TAGS) {
    const list = groups[tag];
    if (!Array.isArray(list) || list.length === 0) dataError('names.json', `groups.${tag}`, 'expected a non-empty list');
    list.forEach((pair, i) => {
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some((name) => typeof name !== 'string' || name === '')) {
        dataError('names.json', `groups.${tag}[${i}]`, 'expected ["transliterated", "English"]');
      }
    });
  }
  return groups as Record<NameGroup, [string, string][]>;
})();

const ROMAN: readonly [number, string][] = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
function roman(n: number): string {
  let out = '';
  for (const [value, numeral] of ROMAN) while (n >= value) { out += numeral; n -= value; }
  return out;
}

export class NameRegistry {
  /** Names still free, per style and group. */
  private readonly pools = new Map<string, string[]>();
  /** How many times each pool has been used up. */
  private readonly rounds = new Map<string, number>();
  private readonly owners = new Map<string, number>();

  constructor(private readonly random: () => number) {}

  /** A name no ship has been given yet, for ship `id`. */
  draw(style: eNameStyle, group: NameGroup, id: number): string {
    const key = `${style}:${group}`;
    let pool = this.pools.get(key);
    if (!pool || pool.length === 0) {
      this.rounds.set(key, (this.rounds.get(key) ?? 0) + (pool ? 1 : 0));
      pool = SHIP_NAMES[group].map(([own, english]) => (style === eNameStyle.English ? english : own));
      this.pools.set(key, pool);
    }
    const i = Math.floor(this.random() * pool.length);
    const base = pool[i];
    pool[i] = pool[pool.length - 1];
    pool.pop();
    const round = this.rounds.get(key) ?? 0;
    let name = round > 0 ? `${base} ${roman(round + 1)}` : base;
    // Two tags share a list (medium and large): a clash gets the next numeral.
    for (let n = round + 2; this.owners.has(name); n++) name = `${base} ${roman(n)}`;
    this.owners.set(name, id);
    return name;
  }

  /** The ship a name was given to. */
  owner(name: string): number | undefined {
    return this.owners.get(name);
  }
}
