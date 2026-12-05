// Group templates (data/groupTemplates.json): what a commander may form a group from. Each slot
// names the classes it accepts ("any": every warship class) and how many ships it takes; a
// one-class template draws every ship from a single class. A template is rolled into a list of
// fleet classes; the caller fills them with commissioned projects (fleetBlueprints.ts). The
// director uses none yet: destroyers, cruisers and capital ships are not commissioned.
import raw from '../../../data/groupTemplates.json';
import { checkOneOf, dataError, freezeData } from '../data';
import { eFleetClass } from '../ship/enums';
import { eGroupTemplate } from './enums';

export interface GroupSlot {
  readonly classes: readonly eFleetClass[];
  readonly count: readonly [number, number];
}

export interface GroupTemplate {
  readonly name: string;
  readonly oneClass: boolean;
  readonly slots: readonly GroupSlot[];
}

const FILE = 'groupTemplates.json';

/** Warship classes a slot of "any" accepts: no auxiliaries or merchants. */
const WARSHIPS: readonly eFleetClass[] = Object.values(eFleetClass).filter(c => c !== eFleetClass.Auxiliary && c !== eFleetClass.Merchant);

export function readGroupTemplates(data: Readonly<Record<string, unknown>>): Readonly<Record<eGroupTemplate, GroupTemplate>> {
  const ids = Object.values(eGroupTemplate);
  for (const key of Object.keys(data)) checkOneOf(FILE, key, key, ids);
  const out = {} as Record<eGroupTemplate, GroupTemplate>;
  for (const id of ids) {
    const entry = data[id] as { name?: unknown; oneClass?: unknown; slots?: unknown } | undefined;
    if (!entry) dataError(FILE, id, 'missing');
    if (typeof entry.name !== 'string') dataError(FILE, `${id}.name`, 'expected a name');
    if (!Array.isArray(entry.slots) || entry.slots.length === 0) dataError(FILE, `${id}.slots`, 'expected a list of slots');
    const slots = entry.slots.map((slot: { classes?: unknown; count?: unknown }, i: number): GroupSlot => {
      const at = `${id}.slots[${i}]`;
      const classes = slot.classes === 'any' ? WARSHIPS
        : Array.isArray(slot.classes) && slot.classes.length > 0 ? slot.classes.map((c: unknown, j: number) => checkOneOf(FILE, `${at}.classes[${j}]`, String(c), Object.values(eFleetClass)))
          : dataError(FILE, `${at}.classes`, 'expected "any" or a list of classes');
      const count = slot.count;
      if (!Array.isArray(count) || count.length !== 2 || !count.every(n => Number.isInteger(n) && n >= 0) || count[0] > count[1]) {
        dataError(FILE, `${at}.count`, 'expected [least, most], whole numbers');
      }
      return { classes, count: [count[0], count[1]] };
    });
    if (slots.reduce((sum, slot) => sum + slot.count[0], 0) < 1) dataError(FILE, `${id}.slots`, 'the group takes no ship');
    out[id] = { name: entry.name, oneClass: entry.oneClass === true, slots };
  }
  return freezeData(out);
}

export const GROUP_TEMPLATES = readGroupTemplates(raw);

/**
 * Roll a template into fleet classes, the first ship leading. `available` says which classes the
 * fleet can supply; null if a slot that must be filled has none.
 */
export function rollGroup(template: GroupTemplate, random: () => number, available: (fleetClass: eFleetClass) => boolean = () => true): eFleetClass[] | null {
  const pick = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  const count = ([least, most]: readonly [number, number]) => least + Math.floor(random() * (most - least + 1));
  const pools = template.slots.map(slot => slot.classes.filter(available));
  if (template.oneClass) {
    const shared = pools.reduce((a, b) => a.filter(c => b.includes(c)));
    if (shared.length === 0) return null;
    const fleetClass = pick(shared);
    return template.slots.flatMap(slot => Array.from({ length: count(slot.count) }, () => fleetClass));
  }
  const ships: eFleetClass[] = [];
  for (const [i, slot] of template.slots.entries()) {
    const n = count(slot.count);
    if (n > 0 && pools[i].length === 0) {
      if (slot.count[0] > 0) return null;
      continue;
    }
    for (let k = 0; k < n; k++) ships.push(pick(pools[i]));
  }
  return ships;
}
