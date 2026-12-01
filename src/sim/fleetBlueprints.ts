// The Royal Fleet as built: one design per class (docs/references/spacecraft-classification.md),
// each with its own trade, not a scaled corvette. Masses follow the classification's subsystem
// budgets; rank follows from the registered mass (ship/registry.ts), so the fleet spans all four:
//
//   IV  PB Lancer     torpedo boat: a swarm on short sorties, FAST only, a small set with a LOCK
//   III FS Vigilant   picket corvette: the Kestrel hull on short legs, the lone searcher
//   II  FF Sentinel   frigate: listens more than it shouts, ARM-heavy, hunts emitters
//   II  DD Halberd    destroyer: the formation's screen, six tubes, six PDS mounts, fast LOCKs
//   I   CC Bastion    cruiser: long-range array, long legs, a raider on its own
//   III PG Pike       patrol ship: leads a boat group (formation), the Kestrel hull on 400 t of hydrogen
//   I   BC Sovereign  battlecruiser: the line, sixteen PDS mounts, the loudest radar in the sector
//   II  AA Collier    fleet auxiliary: the stores ship a convoy exists to deliver
//
// Every ship flies the installed Kestrel dynamics for now; what differs is mass (hit points),
// radar cross-section and plume (from size and thrust), sensors, EW and weapons.
import { SHIPS, type ShipBlueprint } from './blueprints';
import ships from '../../data/ships.json';
import { dataError } from './data';
import { FLEET_CLASSES, type FleetClass } from './ship/registry';

const design = (key: string, at: string): ShipBlueprint => SHIPS[key] ?? dataError('ships.json', at, `no ship "${key}"`);

export const LANCER_BLUEPRINT = design('lancer', 'ships.lancer');
export const PIKE_BLUEPRINT = design('pike', 'ships.pike');
export const VIGILANT_BLUEPRINT = design('vigilant', 'ships.vigilant');
export const SENTINEL_BLUEPRINT = design('sentinel', 'ships.sentinel');
export const HALBERD_BLUEPRINT = design('halberd', 'ships.halberd');
export const BASTION_BLUEPRINT = design('bastion', 'ships.bastion');
export const SOVEREIGN_BLUEPRINT = design('sovereign', 'ships.sovereign');
export const COLLIER_BLUEPRINT = design('collier', 'ships.collier');

/** One Royal Fleet design per class: data/ships.json, `royalFleet`. */
export const ROYAL_FLEET: Readonly<Record<FleetClass, ShipBlueprint>> = Object.fromEntries(
  (Object.keys(FLEET_CLASSES) as FleetClass[]).map((fleetClass) => {
    const key = (ships.royalFleet as Record<string, string>)[fleetClass] ?? dataError('ships.json', `royalFleet.${fleetClass}`, 'missing');
    return [fleetClass, design(key, `royalFleet.${fleetClass}`)];
  })) as Record<FleetClass, ShipBlueprint>;
