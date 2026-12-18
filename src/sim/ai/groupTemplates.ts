// A formation draws individual slots, selects a whole roster or takes its ships from
// the scenario. The caller commissions individual projects and assigns orders.
import raw from '../../../data/groupTemplates.json';
import { checkOneOf, dataError, freezeData } from '../data';
import { eShipType } from '../ship/enums';
import { eGroupTemplate, eGroupTemplateCode } from './enums';

export interface GroupSlot {
  readonly classes: readonly eShipType[];
  readonly count: readonly [number, number];
}

export interface GroupTemplate {
  readonly name: string;
  readonly description: string;
  readonly code: eGroupTemplateCode | null;
  readonly oneClass: boolean;
  /** Each alternative is a complete roster in leader-first order. */
  readonly alternatives?: readonly (readonly eShipType[])[];
  /** No slots or alternatives means the scenario supplies the roster. */
  readonly slots: readonly GroupSlot[] | null;
}

const FILE = 'groupTemplates.json';

const TEMPLATE_CODES: Record<eGroupTemplate, eGroupTemplateCode | null> = {
  [eGroupTemplate.StrikeGroup]: eGroupTemplateCode.StrikeGroup,
  [eGroupTemplate.TacticalGroup]: eGroupTemplateCode.TacticalGroup,
  [eGroupTemplate.Squadron]: eGroupTemplateCode.Squadron,
  [eGroupTemplate.EscortGroup]: eGroupTemplateCode.EscortGroup,
  [eGroupTemplate.Transport]: null,
  [eGroupTemplate.Garrison]: null,
};

/** Warship classes a slot of "any" accepts: no auxiliaries or merchants. */
const WARSHIPS: readonly eShipType[] = Object.values(eShipType).filter(c => c !== eShipType.Auxiliary && c !== eShipType.Merchant);

export function readGroupTemplates(data: Readonly<Record<string, unknown>>): Readonly<Record<eGroupTemplate, GroupTemplate>> {
  const ids = Object.values(eGroupTemplate);
  for (const key of Object.keys(data)) checkOneOf(FILE, key, key, ids);
  const out = {} as Record<eGroupTemplate, GroupTemplate>;
  for (const id of ids) {
    const entry = data[id] as { name?: unknown; description?: unknown; code?: unknown; oneClass?: unknown; slots?: unknown; alternatives?: unknown } | undefined;
    if (!entry) dataError(FILE, id, 'missing');
    if (typeof entry.name !== 'string' || !entry.name.trim()) dataError(FILE, `${id}.name`, 'expected a name');
    if (typeof entry.description !== 'string' || !entry.description.trim()) dataError(FILE, `${id}.description`, 'expected a description');
    const code = TEMPLATE_CODES[id];
    const details = { name: entry.name, description: entry.description, code };
    if (entry.code !== code) dataError(FILE, `${id}.code`, `expected ${code}`);
    if (entry.oneClass !== undefined && typeof entry.oneClass !== 'boolean') dataError(FILE, `${id}.oneClass`, 'expected a boolean');
    if (id === eGroupTemplate.EscortGroup)
    {
      if (entry.slots !== undefined || entry.oneClass) dataError(FILE, id, 'choose a complete escort roster');
      if (!Array.isArray(entry.alternatives) || !entry.alternatives.length)
        dataError(FILE, `${id}.alternatives`, 'expected complete escort rosters');
      const alternatives = entry.alternatives.map((row: unknown, i: number) =>
      {
        const at = `${id}.alternatives[${i}]`;
        if (!Array.isArray(row) || row.length !== 3) dataError(FILE, at, 'expected a leader and two escorts');
        const roster = row.map((type, j) => checkOneOf(FILE, `${at}[${j}]`, String(type), WARSHIPS));
        if (roster[1] !== roster[2]) dataError(FILE, at, 'expected two escorts of one type');
        return roster;
      });
      out[id] = { ...details, oneClass: false, slots: null, alternatives };
      continue;
    }
    if (entry.alternatives !== undefined) dataError(FILE, `${id}.alternatives`, 'unexpected roster choices');
    if (id === eGroupTemplate.Transport || id === eGroupTemplate.Garrison)
    {
      if (entry.slots !== null) dataError(FILE, `${id}.slots`, 'expected null for a scenario roster');
      if (entry.oneClass) dataError(FILE, `${id}.oneClass`, 'a scenario supplies the roster');
      out[id] = { ...details, oneClass: false, slots: null };
      continue;
    }
    if (!Array.isArray(entry.slots) || entry.slots.length === 0) dataError(FILE, `${id}.slots`, 'expected a list of slots');
    const slots = entry.slots.map((slot: { classes?: unknown; count?: unknown }, i: number): GroupSlot => {
      const at = `${id}.slots[${i}]`;
      if (!slot || typeof slot !== 'object') dataError(FILE, at, 'expected a slot');
      const classes = slot.classes === 'any' ? WARSHIPS
        : Array.isArray(slot.classes) && slot.classes.length > 0 ? slot.classes.map((c: unknown, j: number) => checkOneOf(FILE, `${at}.classes[${j}]`, String(c), Object.values(eShipType)))
          : dataError(FILE, `${at}.classes`, 'expected "any" or a list of classes');
      const count = slot.count;
      if (!Array.isArray(count) || count.length !== 2 || !count.every(n => Number.isInteger(n) && n >= 0) || count[0] > count[1]) {
        dataError(FILE, `${at}.count`, 'expected [least, most], whole numbers');
      }
      return { classes, count: [count[0], count[1]] };
    });
    if (slots.reduce((sum, slot) => sum + slot.count[0], 0) < 1) dataError(FILE, `${id}.slots`, 'the group takes no ship');
    out[id] = { ...details, oneClass: entry.oneClass === true, slots };
  }
  return freezeData(out);
}

export const GROUP_TEMPLATES = readGroupTemplates(raw);

/**
 * Draw exact types in slot order, leader first. Return null for a scenario roster or when the
 * supplied fleet cannot fill a required slot. The caller checks capacity for the full draw.
 */
export function rollGroup(template: GroupTemplate, random: () => number, available: (shipType: eShipType) => boolean = () => true): eShipType[] | null {
  const pick = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  if (template.alternatives)
  {
    const eligible = template.alternatives.filter(roster => roster.every(available));
    return eligible.length ? [...pick(eligible)] : null;
  }
  if (template.slots === null) return null;
  const count = ([least, most]: readonly [number, number]) => least + Math.floor(random() * (most - least + 1));
  const pools = template.slots.map(slot => slot.classes.filter(available));
  if (template.oneClass) {
    const shared = pools.reduce((a, b) => a.filter(c => b.includes(c)));
    if (shared.length === 0) return null;
    const shipType = pick(shared);
    return template.slots.flatMap(slot => Array.from({ length: count(slot.count) }, () => shipType));
  }
  const ships: eShipType[] = [];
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
