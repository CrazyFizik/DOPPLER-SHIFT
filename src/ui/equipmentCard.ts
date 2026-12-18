import { DAMAGE_TUNING } from '../sim/ship/damageTuning';
import type { InstallationId } from '../sim/ship/equipment';
import { eSection, eUnitStatus } from '../sim/ship/enums';
import { sectionMax } from '../sim/ship/damage';
import type { SpaceShip } from '../sim/ship/spaceShip';
import type { SubSystem } from '../sim/ship/subsystem';
import { unitsInSection, type ShipUnits } from '../sim/ship/units';
import type { ShipView } from '../sim/ship/view';
import { equipmentReadings, EQUIPMENT_ROWS, type EquipmentReading } from './equipmentReadings';

export const systemNames: Record<InstallationId, string> = {
    esm: 'ESM', irst: 'IRST', pcl: 'PCL', radar: 'SEARCH RADAR', fireControl: 'FC RADAR',
    ew: 'EW', computer: 'FLT COMP', cms: 'CMS', habitat: 'HAB', comms: 'COMMS',
    bay: 'MISSION BAY', pds: 'PDS', rcs: 'RCS', tank: 'FUEL SYS',
    powerPlant: 'PWR PLANT', mainEngine: 'MAIN ENGINE', structure: 'STRUCTURE',
};

const modelLabels: Record<string, string> = {
    'Triplex guidance computer': 'TRIPLEX',
    'Separated brine and water tank cells': 'BRINE + WATER CELLS',
    'Fusion reaction-mass and fuel tankage': 'FUSION TANKS',
    'Hot-water vernier cluster': 'HOT-WATER VERNIERS',
    'Hot-hydrogen thruster cluster': 'H₂ THRUSTERS',
    'Auxiliary fission Brayton plant': 'FISSION BRAYTON',
    'Bimodal Brayton turbo-alternator': 'BIMODAL BRAYTON',
    'Derated nuclear salt-water drive': 'NSWR',
    '2-tube torpedo launcher': '2-TUBE LAUNCHER',
    '1-tube torpedo launcher': '1-TUBE LAUNCHER',
};

export function modelLabel(unit: SubSystem): string
{
    return modelLabels[unit.spec.model] ?? unit.spec.model.toUpperCase();
}

export function write(node: Element, value: string): void
{
    if (node.textContent !== value) node.textContent = value;
}

export function workClock(seconds: number): string
{
    const total = Math.max(0, Math.ceil(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    const two = (n: number) => String(n).padStart(2, '0');
    return `${hours}:${two(minutes)}:${two(total % 60)}`;
}

export function workLabel(seconds: number, active: boolean): string
{
    return !seconds ? '—' : active ? workClock(seconds) : 'HALTED';
}

const impairment: Record<InstallationId, string> = {
    esm: 'RX ↓', irst: 'RX ↓', pcl: 'RX ↓', radar: 'TX / ACC ↓', fireControl: 'TX / ACC ↓',
    ew: 'JAM ↓', computer: '—', cms: `ID ×${DAMAGE_TUNING.identificationRate}`, habitat: 'O₂ ↓', comms: 'TX ↓',
    bay: 'RELOAD ↓', pds: 'RATE ↓', rcs: 'THR ↓', tank: 'LEAK',
    powerPlant: 'GEN ↓', mainEngine: 'THR ↓ FUEL ↑', structure: '—',
};

/** A dependency can suppress output without creating another local repair. */
export function serviceLoss(unit: SubSystem, units: ShipUnits): string | null
{
    if (unit === units.energy.powerPlant && !unit.effectiveness()) return 'NO OUTPUT';
    if (unit === units.flight.mainEngine && !unit.enabled) return 'SCRAM';
    if (!unit.enabled) return unit.switchedOff && !unit.restart_s ? 'OFF' : 'OFFLINE';
    if (!unit.powered) return 'NO POWER';
    if ((unit === units.flight.mainEngine || unit === units.flight.rcs) && !units.flight.tank.enabled) return 'NO FEED';
    if (unit === units.avionics.fireControl && !units.avionics.cms.enabled) return 'NO CMS';
    return null;
}

export function effectLabel(unit: SubSystem, units: ShipUnits): string
{
    // Closing the feed or losing bus power does not seal the tank.
    if (unit === units.flight.tank && unit.status === eUnitStatus.Damaged) return impairment.tank;
    const loss = serviceLoss(unit, units);
    if (loss) return loss === 'OFFLINE' || loss === 'OFF' ? '—' : loss;
    return unit.status === eUnitStatus.Damaged ? impairment[unit.spec.installationId] : '—';
}

/** NORMAL describes condition. ONLINE also requires an available service. */
export function stateLabel(unit: SubSystem, units: ShipUnits): string
{
    if (unit.status !== eUnitStatus.Normal) return unit.status.toUpperCase();
    return serviceLoss(unit, units) ? 'OFFLINE' : 'ONLINE';
}

export function firstRepair(fittings: readonly SubSystem[]): SubSystem | undefined
{
    let first: SubSystem | undefined;
    for (const fitting of fittings)
    {
        if (fitting.nextRepair_s && (!first || fitting.nextRepair_s < first.nextRepair_s)) first = fitting;
    }
    return first;
}

const tonnes = (t: number) => `${Number(t.toFixed(2))} t`;

export function sectionDetails(ship: SpaceShip, section: eSection)
{
    const structure = ship.units.hull.structure;
    const frame = structure.spec.mass_t * (structure.spec.sectionShare[section] ?? 0);
    const remaining = structure.sections[section] ?? 0;
    const maximum = sectionMax(ship, section);
    let next: SubSystem | undefined;
    let installed = 0, count = 0, impaired = 0, failures = 0, outages = 0, isolated = 0, jobs = 0, full = 0;
    for (const unit of unitsInSection(ship.units, section))
    {
        if (unit === structure) continue;
        count++;
        installed += unit.installedMass();
        if (unit.status === eUnitStatus.Damaged) impaired++;
        if (unit.status === eUnitStatus.Failure || unit.destroyed) failures++;
        if (serviceLoss(unit, ship.units)) outages++;
        if (unit.switchedOff) isolated++;
        if (unit.fullRepair_s === 0) continue;
        full = Math.max(full, unit.fullRepair_s);
        if (ship.weapons.destroyed) continue;
        jobs++;
        if (!next || unit.nextRepair_s < next.nextRepair_s) next = unit;
    }
    const readings: EquipmentReading[] = [
        ['FRAME', tonnes(frame)], ['FITTINGS', tonnes(installed)],
        ['DAMAGED', impaired], ['FAILURE', failures],
        ['OUTAGES', outages], ['SW OFF', isolated],
        ['ACTIVE', jobs], ['NEXT SYS', next ? systemNames[next.spec.installationId] : '—'],
    ];
    return { readings, installed, frame, remaining, maximum, count, next, full };
}

export type Selection = SubSystem | eSection;

/** Only the data inside the fixed card changes with selection. */
export function createEquipmentCard(parent: HTMLElement, move: (step: number) => void)
{
    const card = document.createElement('section');
    card.className = 'eng-box equipment-card';
    card.style.setProperty('--reading-rows', String(EQUIPMENT_ROWS));
    card.setAttribute('aria-label', 'Selected item');
    card.innerHTML = `
        <header>
            <strong></strong><span></span>
            <button type="button" aria-keyshortcuts="ArrowUp" aria-label="Previous item" title="Previous [↑]">↑</button>
            <button type="button" aria-keyshortcuts="ArrowDown" aria-label="Next item" title="Next [↓]">↓</button>
        </header>
        <div class="fitting-identity"><span></span><b></b></div>
        <div class="fitting-state"><span>STATE</span><b></b><span></span></div>
        <div class="fitting-readings"></div>
        <footer class="fitting-work">
            <div><span></span><b></b></div>
            <div><span>FULL</span><b></b></div>
        </footer>`;
    parent.append(card);
    const [name, index] = card.querySelectorAll<HTMLElement>('header > :is(strong, span)');
    const [field, model] = card.querySelectorAll<HTMLElement>('.fitting-identity > *');
    const [, state, effect] = card.querySelectorAll<HTMLElement>('.fitting-state > *');
    const readings = card.querySelector<HTMLElement>('.fitting-readings')!;
    const work = card.querySelector<HTMLElement>('.fitting-work')!;
    const [nextStep, lastStep] = work.children;
    const [boundary, restart] = nextStep.children;
    const [finish, full] = lastStep.children;
    const [up, down] = card.querySelectorAll('button');
    up.onclick = () => move(-1);
    down.onclick = () => move(1);
    const cells = Array.from({ length: EQUIPMENT_ROWS * 2 }, () =>
    {
        const row = document.createElement('div');
        const caption = document.createElement('span');
        const value = document.createElement('b');
        row.append(caption, value);
        readings.append(row);
        return { row, caption, value };
    });

    function drawReadings(items: EquipmentReading[]): void
    {
        for (const [i, cell] of cells.entries())
        {
            const item = items[i];
            if (cell.row.hidden !== !item) cell.row.hidden = !item;
            if (!item) continue;
            write(cell.caption, item[0]);
            write(cell.value, String(item[1]));
        }
    }

    function drawWork(label: string, first: number, total: number, active: boolean): void
    {
        // Show only distinct transitions. A single restorative stage needs just FULL.
        if (work.hidden !== !total) work.hidden = !total;
        if (!total) return;
        const showFirst = active && first > 0 && first < total;
        nextStep.toggleAttribute('hidden', !showFirst);
        write(boundary, label);
        write(restart, workLabel(first, active));
        write(finish, active ? 'FULL' : 'REPAIR');
        write(full, workLabel(total, active));
    }

    return (ship: SpaceShip, view: ShipView, selection: Selection, at: number, count: number, docked: boolean): void =>
    {
        const active = !ship.weapons.destroyed;
        const section = typeof selection === 'string';
        write(index, `${at + 1} / ${count}`);
        up.disabled = at <= 0;
        down.disabled = at >= count - 1;
        let status: eUnitStatus;
        if (section)
        {
            const details = sectionDetails(ship, selection);
            const { maximum, remaining, next } = details;
            status = remaining === 0 ? eUnitStatus.Destroyed : remaining < maximum ? eUnitStatus.Damaged : eUnitStatus.Normal;
            write(name, `${selection.toUpperCase()} SECTION`);
            write(field, 'INTEGRITY');
            write(model, `${Math.ceil(remaining)} / ${Math.ceil(maximum)}`);
            write(state, status === eUnitStatus.Normal ? 'INTACT' : status.toUpperCase());
            write(effect, '');
            drawWork('NEXT', next?.nextRepair_s ?? 0, details.full, active);
            drawReadings(details.readings);
        }
        else
        {
            const unit = selection;
            const spec = unit.spec;
            const label = stateLabel(unit, ship.units);
            status = unit.status;
            write(name, systemNames[spec.installationId]);
            write(field, 'MODEL');
            write(model, modelLabel(unit));
            write(state, label);
            const consequence = effectLabel(unit, ship.units);
            write(effect, consequence === '—' ? '' : consequence);
            drawWork('RESTART', unit.restart_s, unit.fullRepair_s, active);
            drawReadings(equipmentReadings(unit, ship, view, docked));
        }
        if (card.dataset.status !== status) card.dataset.status = status;
    };
}
