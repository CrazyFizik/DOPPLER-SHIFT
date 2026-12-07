import { RCS_CHANNEL_SHARE } from '../sim/flight/vernier/dynamics';
import type { SubSystem } from '../sim/ship/subsystem';
import { allUnits, powerState, unitsInSection, type ShipUnits } from '../sim/ship/units';
import type { ShipView } from '../sim/ship/view';
import { length } from '../sim/vec';
import { turnRateText, type HudModel } from './hud';
import { HULL_SECTIONS } from '../sim/ship/subsystem';
import { eUnitStatus, ePowerState, eCrewStatus } from '../sim/ship/enums';
import { unitHitPoints } from '../sim/ship/damage';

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

/** The damage control party as ENG sees it, wired to the simulation by the caller (damage.ts). */
export interface DamageControl {
  /** REPAIR: the unit goes on top of the party's stack. */
  repair(unit: SubSystem): void;
  /** Whether the captain can order this unit repaired: it is DAMAGED, or the party's job. */
  repairable(unit: SubSystem): boolean;
  /** The ordered units, the party's job first. */
  stack(): readonly SubSystem[];
  /** Game seconds of work left on the unit. */
  timeLeft(unit: SubSystem): number;
  /** The air reserve, 0–1, and the game seconds it lasts at the present drain (Infinity when it is not draining). */
  air(): { share: number; left_s: number };
  /** Propellant the tank is losing, tonnes per hour (0 when it holds). */
  leak(): number;
  /** Game seconds until our lost ship's reactor goes up, or null. */
  blastIn(): number | null;
  /** Own crew outcome; escape craft are represented by the evacuation event for now. */
  crew(): { status: eCrewStatus; count: number; evacuationIn: number | null };
}

/** Minutes of repair work, rounded up: the party restores a hit point a minute. */
function minutes(seconds: number): string {
  return `${Math.ceil(seconds / 60)} MIN`;
}

const unitName = (unit: SubSystem) => unit.spec.systemType.toUpperCase();

export function createSupportStations(engineering: HTMLElement, switches?: UnitSwitches, party?: DamageControl) {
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
  /** One table row per fitting: its stack place, hit points with a bar, state and repair time. */
  let unitCells: { unit: SubSystem; row: HTMLTableRowElement; order: HTMLElement; hp: HTMLElement; bar: HTMLElement;
    state: HTMLElement; time: HTMLElement }[] = [];
  // ↑/↓ move the pick along the table while ENG is on screen (the arrows pan the chart on NAV only).
  document.addEventListener('keydown', (event) => {
    if (engineering.hidden || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if ((event.target as Element | null)?.closest?.('input, select, textarea, dialog, [role="dialog"]')) return;
    if (unitCells.length === 0) return;
    const at = unitCells.findIndex(cell => cell.unit === current);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = at < 0 ? (step > 0 ? 0 : unitCells.length - 1) : Math.min(unitCells.length - 1, Math.max(0, at + step));
    picked = unitCells[next].unit;
    current = picked;
    for (const cell of unitCells) cell.row.toggleAttribute('data-selected', cell.unit === current);
    unitCells[next].row.scrollIntoView({ block: 'nearest' });
    event.preventDefault();
  });

  // DAMAGE CONTROL: the captain picks a unit on the schematic and orders it repaired; the
  // party drops what it is doing for it, and the job it leaves waits on the stack below.
  const control = instrument(left, 'DAMAGE CONTROL');
  control.dataset.box = 'damage-control';
  const chosen = readout(control, 'Selected');
  const job = readout(control, 'Party');
  // Lasting effects (damage-system.md §3) show only while they last.
  const air = readout(control, 'Air reserve');
  const leak = readout(control, 'Tank leak');
  const crewReadout = readout(control, 'Crew');
  const blast = readout(control, 'Reactor');
  blast.classList.add('warn');
  const queue = document.createElement('ol');
  queue.className = 'repair-stack';
  queue.setAttribute('aria-label', 'Repair orders waiting, next first');
  const repairKey = document.createElement('div');
  repairKey.className = 'deck-keys';
  repairKey.innerHTML = `<button type="button" data-key="l" aria-keyshortcuts="L" id="eng-repair"
    title="Order the selected DAMAGED unit repaired: the party switches it off and starts at once">REPAIR <kbd aria-hidden="true">L</kbd></button>`;
  const repairButton = repairKey.querySelector('button')!;
  control.append(queue, repairKey);
  /** The unit picked on the schematic; without a pick, the first DAMAGED unit not yet ordered. */
  let picked: SubSystem | null = null;
  let current: SubSystem | null = null;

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
  const deckFrames = new Map<SubSystem['spec']['section'], { row: HTMLElement; state: HTMLElement; bar: HTMLElement; max: number }>();
  const onToggle = switches && ((unit: SubSystem) => switches.toggle(unit));
  const canToggle = switches && ((unit: SubSystem) => switches.switchable(unit));
  const isOff = switches && ((unit: SubSystem) => switches.isOff(unit));
  let entries: { unit: SubSystem; value: HTMLElement }[] = [];

  return {
    /** REPAIR (L): order the selected unit repaired, if it can be. */
    repairSelected(): void {
      if (party && current && party.repairable(current) && party.stack()[0] !== current) party.repair(current);
    },
    updateEngineering(units: ShipUnits, view: ShipView, model: HudModel): void {
      const damage = view.lastHit;
      let report = 'None';
      if (damage) {
        const name = damage.unit;
        report = `${damage.section.toUpperCase()}, ${name.toUpperCase()} ${damage.status.toUpperCase()}`;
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
        // The hull's frame is not one unit: each section is a window whose header is its frame,
        // with the section's mass (fittings and its share of the frame) and hit points.
        decks.replaceChildren(...sections.map((section, index) => {
          const deck = document.createElement('section');
          deck.className = 'deck';
          // A table per section with the same fixed columns, so the columns line up down the ship.
          const body = document.createElement('table');
          body.className = 'unit-table';
          body.innerHTML = `<colgroup><col class="c-order"><col class="c-system"><col class="c-model"><col class="c-mass">
            <col class="c-hp"><col class="c-state"><col class="c-time"><col class="c-power"></colgroup>`
            + (index === 0 ? `<thead><tr><th>#</th><th>SYSTEM</th><th>MODEL</th><th>MASS</th><th>HP</th><th>STATE</th><th>REPAIR</th><th>PWR</th></tr></thead>` : '');
          const rows = document.createElement('tbody');
          body.append(rows);
          const fittings = unitsInSection(units, section).filter(unit => unit !== structure);
          for (const unit of fittings.sort((a, b) => a.spec.slot - b.spec.slot)) {
            const row = document.createElement('tr');
            row.className = 'unit';
            row.title = unit.spec.description;
            const cell = (className: string, text = '') => {
              const td = document.createElement('td');
              td.className = className;
              td.textContent = text;
              row.append(td);
              return td;
            };
            const order = cell('unit-order');
            cell('unit-name', unitName(unit));
            cell('unit-model', unit.spec.model);
            cell('unit-mass', `${tonnes.format(unit.installedMass())} t`);
            const hpCell = cell('unit-hp');
            const hp = document.createElement('span');
            const bar = document.createElement('i');
            const track = document.createElement('span');
            track.className = 'unit-bar';
            track.append(bar);
            hpCell.append(hp, track);
            const state = cell('unit-state');
            const time = cell('unit-time');
            const powerCell = cell('unit-switch');
            // A power switch per unit (for trials): off is OFFLINE, on restores its condition.
            if (onToggle && canToggle?.(unit)) {
              const power = document.createElement('button');
              power.type = 'button';
              power.className = 'unit-power';
              power.title = 'Switch this unit off or back on (for trials)';
              power.addEventListener('click', () => onToggle(unit));
              powerCell.append(power);
              powerButtons.set(unit, power);
            }
            // A click on the row picks the unit for REPAIR.
            row.addEventListener('click', (event) => {
              if ((event.target as Element).closest('button')) return;
              picked = unit;
            });
            rows.append(row);
            unitCells.push({ unit, row, order, hp, bar, state, time });
          }
          // The header is the section's frame: its state, and a breached frame (0 %) exposes every
          // unit in the section to every hit.
          const share = structure.spec.sectionShare[section] ?? 0;
          const head = document.createElement('h3');
          head.className = 'deck-head';
          const name = document.createElement('span');
          name.className = 'deck-name';
          const sectionMass = structure.installedMass() * share + fittings.reduce((sum, unit) => sum + unit.installedMass(), 0);
          name.textContent = `${section.toUpperCase()} · ${tonnes.format(sectionMass)} t`;
          name.title = `${structure.spec.description} Frame: ${tonnes.format(structure.installedMass() * share)} t.`;
          const state = document.createElement('span');
          state.className = 'unit-state';
          const bar = document.createElement('i');
          const track = document.createElement('span');
          track.className = 'unit-bar';
          track.append(bar);
          head.append(name, state, track);
          deckFrames.set(section, { row: head, state, bar, max: structure.spec.maxPoints * share });
          deck.style.flexGrow = String(rows.childElementCount + 1);
          deck.append(head, body);
          return deck;
        }));
        setText(dryMass, `${tonnes.format(total)} t`);
      }
      const structure = units.hull.structure;
      for (const [section, { row, state, bar, max }] of deckFrames) {
        const points = Math.max(0, structure.sections[section] ?? max);
        const left = max > 0 ? points / max : 1;
        const status = left === 0 ? eUnitStatus.Destroyed : left < 1 ? eUnitStatus.Damaged : eUnitStatus.Online;
        if (row.dataset.status !== status) row.dataset.status = status;
        setText(state, `${status.toUpperCase()} · HP ${Math.ceil(points)} / ${Math.ceil(max)}`);
        const width = `${Math.ceil(100 * left)}%`;
        if (bar.style.width !== width) bar.style.width = width;
      }
      for (const [unit, power] of powerButtons) {
        const off = isOff?.(unit) ?? false;
        if (power.textContent !== (off ? 'OFF' : 'ON')) power.textContent = off ? 'OFF' : 'ON';
        power.setAttribute('aria-pressed', String(!off));
      }
      for (const { unit, row, hp, state, bar, time } of unitCells) {
        // An unpowered unit shows grey, as OFFLINE, and says why.
        const status = unit.powered ? unit.status : eUnitStatus.Offline;
        if (row.dataset.status !== status) row.dataset.status = status;
        // The drive reactor switched off is a SCRAM: it says so where OFFLINE would. Health runs
        // from −100 % (destroyed) to 100 %; the bar shows what is above zero.
        const word = unit === units.flight.mainEngine && unit.status === eUnitStatus.Offline ? 'SCRAM'
          : unit.powered ? unit.status.toUpperCase() : 'NO POWER';
        const waiting = party && party.crew().status === eCrewStatus.Aboard
          && (unit.status === eUnitStatus.Damaged || unit.status === eUnitStatus.Repairing);
        setText(state, word);
        const points = unitHitPoints(unit);
        setText(hp, `${Math.round(unit.health * points)} / ${points}`);
        setText(time, waiting ? minutes(party.timeLeft(unit)) : '');
        const width = `${Math.max(0, Math.round(unit.health * 100))}%`;
        if (bar.style.width !== width) bar.style.width = width;
      }
      if (party) {
        const crew = party.crew();
        const aboard = crew.status === eCrewStatus.Aboard;
        const stack = party.stack();
        // A pick that can no longer be ordered (repaired, destroyed) gives way to the next DAMAGED unit not yet ordered.
        const next = unitCells.map(cell => cell.unit).find(unit => unit.status === eUnitStatus.Damaged && !stack.includes(unit));
        current = (picked && party.repairable(picked) ? picked : next) ?? picked;
        for (const { unit, row, order } of unitCells) {
          if ((row.dataset.selected === '') !== (unit === current)) row.toggleAttribute('data-selected', unit === current);
          const place = stack.indexOf(unit);
          setText(order, place < 0 ? '' : String(place + 1));
        }
        setText(chosen, current ? `${unitName(current)} · ${current.status.toUpperCase()} ${Math.round(current.health * unitHitPoints(current))} / ${unitHitPoints(current)} HP` : 'None');
        repairButton.disabled = !current || !party.repairable(current) || stack[0] === current;
        const head = stack[0];
        setText(job, !aboard ? (crew.status === eCrewStatus.Evacuating ? 'Evacuating' : 'No crew aboard')
          : head ? `${unitName(head)} · ${minutes(party.timeLeft(head))} LEFT` : 'Standing by');
        job.classList.toggle('warn', head !== undefined);
        const reserve = party.air();
        air.parentElement!.hidden = !aboard || reserve.share >= 1;
        setText(air, `${Math.floor(reserve.share * 100)}%${Number.isFinite(reserve.left_s) ? ` · ${minutes(reserve.left_s)} LEFT` : ' · REFILLING'}`);
        air.classList.toggle('warn', Number.isFinite(reserve.left_s));
        const lost = party.leak();
        leak.parentElement!.hidden = lost <= 0;
        setText(leak, `${tonnes.format(lost)} t/h`);
        leak.classList.toggle('warn', lost > 0);
        const blastIn = party.blastIn();
        const crewText = crew.status === eCrewStatus.Evacuating
          ? `${crew.count} EVACUATING${crew.evacuationIn === null ? '' : ` · ${minutes(crew.evacuationIn)} LEFT`}`
          : crew.status === eCrewStatus.Evacuated ? `${crew.count} EVACUATED`
          : crew.status === eCrewStatus.Dead ? 'ALL HANDS LOST' : `${crew.count} ABOARD`;
        setText(crewReadout, crewText);
        crewReadout.classList.toggle('warn', crew.status === eCrewStatus.Evacuating || crew.status === eCrewStatus.Dead);
        blast.parentElement!.hidden = blastIn === null;
        setText(blast, blastIn === null ? '' : `REACTOR BLAST IN ${minutes(blastIn)}`);
        const waitingKey = stack.slice(1).map(unit => unit.spec.installationId).join(',');
        if (queue.dataset.key !== waitingKey) {
          queue.dataset.key = waitingKey;
          queue.replaceChildren(...stack.slice(1).map(unit => {
            const item = document.createElement('li');
            item.textContent = unitName(unit);
            item.append(Object.assign(document.createElement('span'), { className: 'repair-time' }));
            return item;
          }));
        }
        stack.slice(1).forEach((unit, i) => {
          const time = queue.children[i]?.querySelector<HTMLElement>('.repair-time');
          if (time) setText(time, minutes(party.timeLeft(unit)));
        });
      }
      control.hidden = !party;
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
