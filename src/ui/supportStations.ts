import { RCS_CHANNEL_SHARE } from '../sim/flight/vernier/dynamics';
import type { SubSystem } from '../sim/ship/subsystem';
import { allUnits, type ShipUnits } from '../sim/ship/units';
import type { ShipView } from '../sim/ship/view';
import { length } from '../sim/vec';
import { turnRateText, type HudModel } from './hud';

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

export function createSupportStations(engineering: HTMLElement) {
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
  const hull = readout(flight, 'Hull integrity');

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
  const reactor = readout(electrical, 'Reactor rating');
  readout(electrical, 'Ship load').textContent = 'Not metered';

  const systems = instrument(left, 'INSTALLED SYSTEMS');
  const lastHit = readout(systems, 'Last hit');
  lastHit.setAttribute('role', 'status');
  const dryMass = readout(systems, 'Total dry mass');
  const register = document.createElement('div');
  systems.append(register);
  let installed: ShipUnits | undefined;
  let entries: { unit: SubSystem; value: HTMLElement }[] = [];

  return {
    updateEngineering(units: ShipUnits, view: ShipView, model: HudModel): void {
      const damage = view.lastHit;
      let report = 'None';
      if (damage) {
        const name = damage.unit === units.flight.mainEngine.spec.name ? `Main engine · ${damage.unit}` : damage.unit;
        report = `${damage.section.toUpperCase()} · ${name} · ${damage.status.toUpperCase()}`;
      }
      setText(lastHit, report);
      lastHit.classList.toggle('warn', damage !== null);
      if (installed !== units) {
        installed = units;
        const unitList = allUnits(units);
        register.replaceChildren();
        entries = [];
        const total = unitList.reduce((sum, unit) => sum + unit.installedMass(), 0);
        const order: SubSystem['spec']['section'][] = ['bow', 'fwd', 'mid', 'aft', 'stern'];
        unitCells = [];
        decks.replaceChildren(...order.filter(section => unitList.some(unit => unit.spec.section === section)).map(section => {
          const deck = document.createElement('section');
          deck.className = 'deck';
          const name = document.createElement('h3');
          name.textContent = section.toUpperCase();
          const body = document.createElement('div');
          body.className = 'deck-units';
          for (const unit of unitList.filter(candidate => candidate.spec.section === section)) {
            const row = document.createElement('div');
            row.className = 'unit';
            const label = document.createElement('span');
            label.className = 'unit-name';
            label.textContent = `${unit.spec.name} · ${tonnes.format(unit.installedMass())} t`;
            const state = document.createElement('span');
            state.className = 'unit-state';
            const bar = document.createElement('i');
            const track = document.createElement('span');
            track.className = 'unit-bar';
            track.append(bar);
            row.append(label, state, track);
            body.append(row);
            unitCells.push({ unit, row, state, bar });
          }
          deck.style.flexGrow = String(body.childElementCount);
          deck.append(name, body);
          return deck;
        }));
        setText(dryMass, `${tonnes.format(total)} t`);
      }
      for (const { unit, row, state, bar } of unitCells) {
        if (row.dataset.status !== unit.status) row.dataset.status = unit.status;
        setText(state, `${unit.status.toUpperCase()} ${Math.round(unit.health * 100)}%`);
        const width = `${Math.round(unit.health * 100)}%`;
        if (bar.style.width !== width) bar.style.width = width;
      }
      for (const { unit, value } of entries) {
        let status = unit.status.toUpperCase();
        if (unit === units.flight.computer && unit.status !== 'normal') {
          status += unit.effectiveness() === 0 ? ' · COAST ONLY' : ' · STOP / COAST ONLY';
        }
        setText(value, `${tonnes.format(unit.installedMass())} t · ${status} · ${Math.round(unit.health * 100)}%`);
        value.classList.toggle('warn', unit.status !== 'normal');
      }

      setText(speed, `${length(view.own.vel).toFixed(3)} km/s`);
      setText(acceleration, `${(model.accel * 1000).toFixed(3)} m/s²`);
      setText(rotation, turnRateText(view.own.angVel));
      setText(mass, `${tonnes.format(model.mass)} t`);
      setText(deltaV, `${model.dv.toFixed(2)} / ${model.dvFull.toFixed(2)} km/s`);
      setText(hull, view.weapons.destroyed ? 'DESTROYED' : `${Math.ceil(view.weapons.hull)} %`);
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
      setText(reactor, `${units.energy.reactor.spec.electric_MW} MW`);
    },
  };
}
