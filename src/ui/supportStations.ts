import { RCS_CHANNEL_SHARE } from '../sim/flight/vernier/dynamics';
import type { SubSystem } from '../sim/ship/subsystem';
import { allUnits, powerState, unitsInSection, type ShipUnits } from '../sim/ship/units';
import type { ShipView } from '../sim/ship/view';
import { length } from '../sim/vec';
import { turnRateText, type HudModel } from './hud';
import { HULL_SECTIONS } from '../sim/ship/subsystem';
import { eUnitStatus, ePowerState } from '../sim/ship/enums';

const tonnes = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const standardGravity = 0.00980665; // km/s²

function instrument(parent: HTMLElement, title: string): HTMLElement {
  const section = document.createElement('section');
  section.className = 'instrument';
  const heading = document.createElement('h2');
  heading.className = 'section';
  heading.textContent = title;
  section.append(heading);
  parent.append(section);
  return section;
}

function readout(parent: HTMLElement, label: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'row';
  const caption = document.createElement('span');
  caption.textContent = label;
  const value = document.createElement('span');
  row.append(caption, value);
  parent.append(row);
  return value;
}

function setText(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/** The ENG board's unit power switches (for trials), wired to the simulation by the caller. */
export interface UnitSwitches {
  toggle(unit: SubSystem): void;
  switchable(unit: SubSystem): boolean;
  isOff(unit: SubSystem): boolean;
}

export function createSupportStations(engineering: HTMLElement, switches?: UnitSwitches) {
  const grid = document.createElement('div');
  grid.className = 'console';
  const left = document.createElement('div');
  left.className = 'rail rail-left';
  const centre = document.createElement('div');
  centre.className = 'console-main';
  const right = document.createElement('div');
  right.className = 'rail rail-right';
  grid.append(left, centre, right);
  engineering.append(grid);

  // The schematic: one deck per section, bow at the top, the drive below the stern.
  const schematic = document.createElement('div');
  schematic.className = 'schematic';
  schematic.setAttribute('aria-label', 'Ship schematic by section, bow at the top');
  const schematicTitle = document.createElement('div');
  schematicTitle.className = 'schematic-title';
  schematicTitle.innerHTML = '<span>SHIP SCHEMATIC</span><span>BOW ▲</span>';
  const decks = document.createElement('div');
  decks.className = 'decks';
  const drive = document.createElement('div');
  drive.className = 'deck-engine';
  drive.textContent = '▼ DRIVE ▼';
  schematic.append(schematicTitle, decks, drive);
  centre.append(schematic);
  let unitCells: { unit: SubSystem; row: HTMLElement; state: HTMLElement; bar: HTMLElement }[] = [];

  const flight = instrument(left, 'FLIGHT');
  const speed = readout(flight, 'Speed');
  const acceleration = readout(flight, 'Acceleration');
  const rotation = readout(flight, 'Turn rate');
  const mass = readout(flight, 'Flight mass');
  const deltaV = readout(flight, 'ΔV remaining / full');
  // The autopilot's target velocity in sector axes; the hull's state is on the schematic.
  const target = readout(flight, 'Target velocity X / Y');

  // One wide column of readouts beside the schematic: flight, propulsion, power, installed systems.
  const propulsion = instrument(left, 'PROPULSION');
  const fuel = readout(propulsion, 'Fuel aboard / capacity');
  const thrust = readout(propulsion, 'Main thrust / rated');
  const exhaustSpeed = readout(propulsion, 'Exhaust speed');
  const twr = readout(propulsion, 'Main-engine TWR');
  const jetPower = readout(propulsion, 'Jet power / rated');
  const rcs = document.createElement('div');
  const translation = readout(rcs, 'RCS translation');
  const torque = readout(rcs, 'RCS torque');
  propulsion.append(rcs);

  const electrical = instrument(left, 'ELECTRICAL POWER');
  const reactor = readout(electrical, 'Power plant rating');
  readout(electrical, 'Ship load').textContent = 'Not metered';

  const systems = instrument(left, 'INSTALLED SYSTEMS');
  const lastHit = readout(systems, 'Last hit');
  lastHit.setAttribute('role', 'status');
  const dryMass = readout(systems, 'Total dry mass');
  const register = document.createElement('div');
  systems.append(register);
  let installed: ShipUnits | undefined;
  const powerButtons = new Map<SubSystem, HTMLButtonElement>();
  const deckFrames = new Map<SubSystem['spec']['section'], { row: HTMLElement; state: HTMLElement; bar: HTMLElement }>();
  const onToggle = switches && ((unit: SubSystem) => switches.toggle(unit));
  const canToggle = switches && ((unit: SubSystem) => switches.switchable(unit));
  const isOff = switches && ((unit: SubSystem) => switches.isOff(unit));
  let entries: { unit: SubSystem; value: HTMLElement }[] = [];

  return {
    updateEngineering(units: ShipUnits, view: ShipView, model: HudModel): void {
      const damage = view.lastHit;
      let report = 'None';
      if (damage) {
        const name = damage.unit;
        report = `${damage.section.toUpperCase()} · ${name.toUpperCase()} · ${damage.status.toUpperCase()}`;
      }
      setText(lastHit, report);
      lastHit.classList.toggle('warn', damage !== null);
      if (installed !== units) {
        installed = units;
        const unitList = allUnits(units);
        register.replaceChildren();
        entries = [];
        const total = unitList.reduce((sum, unit) => sum + unit.installedMass(), 0);
        powerButtons.clear();
        deckFrames.clear();
        unitCells = [];
        const structure = units.hull.structure;
        const sections = HULL_SECTIONS.filter(section => Object.hasOwn(structure.spec.sectionShare, section));
        // The hull's frame is not one unit: each section shows its own share as its STRUCTURE row.
        decks.replaceChildren(...sections.map(section => {
          const deck = document.createElement('section');
          deck.className = 'deck';
          const name = document.createElement('h3');
          name.textContent = section.toUpperCase();
          const body = document.createElement('div');
          body.className = 'deck-units';
          const fittings = unitsInSection(units, section).filter(unit => unit !== structure);
          for (const unit of fittings.sort((a, b) => a.spec.slot - b.spec.slot)) {
            const row = document.createElement('div');
            row.className = 'unit';
            const label = document.createElement('span');
            label.className = 'unit-name';
            label.textContent = `${unit.spec.systemType.toUpperCase()} · ${unit.spec.model} · ${tonnes.format(unit.installedMass())} t`;
            label.title = unit.spec.description;
            const state = document.createElement('span');
            state.className = 'unit-state';
            const bar = document.createElement('i');
            const track = document.createElement('span');
            track.className = 'unit-bar';
            track.append(bar);
            row.append(label, state, track);
            // A power switch per unit (for trials): off is OFFLINE, on restores its condition.
            if (onToggle && canToggle?.(unit)) {
              const power = document.createElement('button');
              power.type = 'button';
              power.className = 'unit-power';
              power.title = 'Switch this unit off or back on (for trials)';
              power.addEventListener('click', () => onToggle(unit));
              row.append(power);
              powerButtons.set(unit, power);
            }
            body.append(row);
            unitCells.push({ unit, row, state, bar });
          }
          // The section's STRUCTURE: its share of the frame. It is the section's state: a breached
          // frame (0 %) exposes every unit in the section to every hit.
          const share = structure.spec.sectionShare[section] ?? 0;
          if (share > 0) {
            const row = document.createElement('div');
            row.className = 'unit';
            const label = document.createElement('span');
            label.className = 'unit-name';
            label.textContent = `STRUCTURE · ${tonnes.format(structure.installedMass() * share)} t`;
            label.title = structure.spec.description;
            const state = document.createElement('span');
            state.className = 'unit-state';
            const bar = document.createElement('i');
            const track = document.createElement('span');
            track.className = 'unit-bar';
            track.append(bar);
            row.append(label, state, track);
            // First in its section: the frame that carries everything else in it.
            body.prepend(row);
            deckFrames.set(section, { row, state, bar });
          }
          deck.style.flexGrow = String(body.childElementCount);
          deck.append(name, body);
          return deck;
        }));
        setText(dryMass, `${tonnes.format(total)} t`);
      }
      const structure = units.hull.structure;
      for (const [section, { row, state, bar }] of deckFrames) {
        const max = structure.spec.maxPoints * (structure.spec.sectionShare[section] ?? 0);
        const left = max > 0 ? Math.max(0, (structure.sections[section] ?? max) / max) : 1;
        const status = left === 0 ? eUnitStatus.Destroyed : left < 1 ? eUnitStatus.Damaged : eUnitStatus.Online;
        if (row.dataset.status !== status) row.dataset.status = status;
        setText(state, `${status.toUpperCase()} ${Math.ceil(100 * left)}%`);
        const width = `${Math.ceil(100 * left)}%`;
        if (bar.style.width !== width) bar.style.width = width;
      }
      for (const [unit, power] of powerButtons) {
        const off = isOff?.(unit) ?? false;
        if (power.textContent !== (off ? 'OFF' : 'ON')) power.textContent = off ? 'OFF' : 'ON';
        power.setAttribute('aria-pressed', String(!off));
      }
      for (const { unit, row, state, bar } of unitCells) {
        // An unpowered unit shows grey, as OFFLINE, and says why.
        const status = unit.powered ? unit.status : eUnitStatus.Offline;
        if (row.dataset.status !== status) row.dataset.status = status;
        // The drive reactor shut down is a SCRAM: it says so where OFFLINE would.
        const word = unit === units.flight.mainEngine && unit.status === eUnitStatus.Offline ? 'SCRAM'
          : unit.powered ? unit.status.toUpperCase() : 'NO POWER';
        setText(state, `${word} ${Math.round(unit.health * 100)}%`);
        const width = `${Math.round(unit.health * 100)}%`;
        if (bar.style.width !== width) bar.style.width = width;
      }
      for (const { unit, value } of entries) {
        let status = unit.powered ? unit.status.toUpperCase() : 'NO POWER';
        if (unit === units.flight.computer && unit.status !== eUnitStatus.Online) {
          status += unit.effectiveness() === 0 ? ' · COAST ONLY' : ' · STOP / COAST ONLY';
        }
        setText(value, `${tonnes.format(unit.installedMass())} t · ${status} · ${Math.round(unit.health * 100)}%`);
        value.classList.toggle('warn', unit.status !== eUnitStatus.Online || !unit.powered);
      }

      setText(speed, `${length(view.own.vel).toFixed(3)} km/s`);
      setText(acceleration, `${(model.accel * 1000).toFixed(3)} m/s²`);
      setText(rotation, turnRateText(view.own.angVel));
      setText(mass, `${tonnes.format(model.mass)} t`);
      setText(deltaV, `${model.dv.toFixed(2)} / ${model.dvFull.toFixed(2)} km/s`);
      // Beyond the preview the components are where it ends, the trend going on: marked with "…".
      const tv = model.targetVelocity;
      setText(target, tv === null ? '---' : `${tv.velocity.x.toFixed(3)} / ${tv.velocity.y.toFixed(3)} km/s${tv.open ? ' …' : ''}`);
      setText(fuel, `${tonnes.format(view.own.propellant)} / ${tonnes.format(units.flight.tank.spec.capacity_t)} t`);
      const ratedThrust = units.flight.mainEngine.spec.thrust_kN;
      setText(thrust, `${(view.throttle * ratedThrust).toFixed(0)} / ${ratedThrust} kN`);
      setText(exhaustSpeed, `${units.flight.mainEngine.spec.exhaustVelocity_kms} km/s`);
      setText(twr, (model.mainAccelMax / standardGravity).toFixed(3));
      setText(jetPower, `${model.power.toFixed(1)} / ${model.powerMax.toFixed(1)} GW`);
      const verniers = model.verniers;
      rcs.hidden = !verniers;
      if (verniers) {
        const limit = Math.round(100 * RCS_CHANNEL_SHARE);
        setText(translation, `${Math.round(100 * verniers.translation)} / ${limit} %`);
        setText(torque, `${Math.round(100 * verniers.torque)} / ${limit} %`);
      }
      const power = powerState(units);
      setText(reactor, `${units.energy.powerPlant.spec.electric_MW} MW${power === ePowerState.Scram ? ' · REACTOR SCRAM' : power === ePowerState.Down ? ' · POWER DOWN' : ''}`);
      reactor.classList.toggle('warn', power !== ePowerState.On);
    },
  };
}
