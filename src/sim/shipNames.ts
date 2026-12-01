// Ship names (data/names.json, from the owner's P22 Space Battle: ShipNames.cs). As in P22, a
// ship draws from the names of its size tag (CalculateSizeType): registered mass on the star
// ship or star cruiser scale of its hull (ship/registry.ts). The size tag is an internal feature
// for naming, independent of the rank. Each name is kept as transliterated and in English: the
// Imperial Fleet sails under the transliterated names (Gangut, Peresvet, Almaz); the Royal Fleet
// under the English ones (HMS Victory, HMS Glory, HMS Emerald).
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
import type { HullType } from './ship/registry';

/** P22's size tags (eSizeTag), which pick the name list. */
export type SizeTag = 'SmallStarShip' | 'MediumStarShip' | 'LargeStarShip' | 'LightStarCruiser' | 'HeavyStarCruiser';
/** Name pools go by size tag. */
export type NameGroup = SizeTag;
const TAGS: readonly SizeTag[] = ['SmallStarShip', 'MediumStarShip', 'LargeStarShip', 'LightStarCruiser', 'HeavyStarCruiser'];

/** The least registered mass of each tag above SmallStarShip, t (data/names.json floors_t). */
export const SIZE_FLOOR: Readonly<Record<Exclude<SizeTag, 'SmallStarShip'>, number>> = names.floors_t;

/**
 * P22's CalculateSizeType: star cruisers are heavy from the heavy floor, light from the light
 * floor; star ships large from the large floor, medium from the medium floor; everything else
 * (a light star cruiser included, as in P22) is a small star ship.
 */
export function sizeTag(mass_t: number, hull: HullType): SizeTag {
  if (hull === 'starcruiser' && mass_t >= SIZE_FLOOR.HeavyStarCruiser) return 'HeavyStarCruiser';
  if (hull === 'starcruiser' && mass_t >= SIZE_FLOOR.LightStarCruiser) return 'LightStarCruiser';
  if (hull === 'starship' && mass_t >= SIZE_FLOOR.LargeStarShip) return 'LargeStarShip';
  if (hull === 'starship' && mass_t >= SIZE_FLOOR.MediumStarShip) return 'MediumStarShip';
  return 'SmallStarShip';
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

/** Which rendering a fleet uses: transliterated (Imperial) or English (Royal). */
export type NameStyle = 'transliterated' | 'english';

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
  draw(style: NameStyle, group: NameGroup, id: number): string {
    const key = `${style}:${group}`;
    let pool = this.pools.get(key);
    if (!pool || pool.length === 0) {
      this.rounds.set(key, (this.rounds.get(key) ?? 0) + (pool ? 1 : 0));
      pool = SHIP_NAMES[group].map(([own, english]) => (style === 'english' ? english : own));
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
