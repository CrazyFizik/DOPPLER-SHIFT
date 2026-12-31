import { EquipmentLabels } from '../game/EquipmentLabels';
import { massBudget } from '../sim/blueprints';
import { RCS_CHANNEL_SHARE } from '../sim/flight/vernier/dynamics';
import { leakRate, switchable } from '../sim/ship/damage';
import { eCrewStatus, eSection, eUnitStatus } from '../sim/ship/enums';
import type { SpaceShip } from '../sim/ship/spaceShip';
import { HULL_SECTIONS, type SubSystem } from '../sim/ship/subsystem';
import { unitsInSection } from '../sim/ship/units';
import type { ShipView } from '../sim/ship/view';
import { length, toBearingDeg } from '../sim/vec';
import { createEquipmentCard, effectLabel, firstRepair, modelLabel, sectionDetails, stateLabel,
    workClock, workLabel, write, type Selection } from './equipmentCard';
import { FlightReadout } from './models/FlightReadout';
import type { IFlightReadout } from './models/IFlightReadout';
import './engineering.css';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const standardGravity = 0.00980665; // km/s²

function instruments(parent: HTMLElement, title: string, labels: string[])
{
    const box = document.createElement('section');
    box.className = 'eng-box eng-meter';
    const heading = document.createElement('header');
    heading.textContent = title;
    box.append(heading);
    parent.append(box);
    const values = labels.map(label =>
    {
        const row = document.createElement('div');
        const caption = document.createElement('span');
        caption.textContent = label;
        const reading = document.createElement('b');
        row.append(caption, reading);
        box.append(row);
        return reading;
    });
    return (readings: string[]) => readings.forEach((value, i) => write(values[i], value));
}

function overview(rail: HTMLElement)
{
    const top = document.createElement('div');
    top.className = 'eng-overview';
    const flight = instruments(top, 'FLIGHT', ['SPD', 'ACC', 'HDG', 'ROT', 'TV X', 'TV Y', 'MASS', 'DRY']);
    const engine = instruments(top, 'ENGINE', ['ΔV', 'FUEL', 'THR', 'TWR', 'VE', 'JET', 'RCS', 'TQR']);
    const power = document.createElement('section');
    power.className = 'eng-box eng-power';
    power.innerHTML = '<strong>PWR</strong><span>GEN</span><b></b><b></b>';
    const [output, mode] = power.querySelectorAll('b');
    rail.append(top, power);
    return (ship: SpaceShip, view: ShipView, model: IFlightReadout) =>
    {
        const { flight: { tank, mainEngine }, energy: { powerPlant } } = ship.units;
        const tv = model.Target;
        const target = (axis: 'x' | 'y') => tv ? `${tv.velocity[axis].toFixed(3)} KM/S${tv.open ? ' …' : ''}` : '—';
        flight([
            `${length(view.own.vel).toFixed(3)} KM/S`, `${(model.Accel_kms2 * 1000).toFixed(3)} M/S²`,
            `${String(Math.round(toBearingDeg(view.own.heading)) % 360).padStart(3, '0')}°`, FlightReadout.TurnRate(view.own.angVel),
            target('x'), target('y'), `${number.format(model.Mass_t)} T`, `${number.format(massBudget(ship.blueprint).dry)} T`,
        ]);
        const rated = mainEngine.spec.thrust_kN;
        const channel = (share?: number) => share === undefined ? '—'
            : `${Math.round(share * 100)} / ${Math.round(100 * RCS_CHANNEL_SHARE)} %`;
        engine([
            `${model.DeltaV_kms.toFixed(2)} / ${model.FullDeltaV_kms.toFixed(2)} KM/S`,
            `${number.format(view.own.propellant)} / ${number.format(tank.spec.capacity_t)} T`,
            `${Math.round(view.throttle * rated)} / ${rated} KN`, (model.MainAccel_kms2 / standardGravity).toFixed(3),
            `${number.format(mainEngine.spec.exhaustVelocity_kms * ship.helm.exhaustFactor)} KM/S`,
            `${model.Power_GW.toFixed(1)} / ${model.FullPower_GW.toFixed(1)} GW`,
            channel(model.Verniers?.Translation), channel(model.Verniers?.Torque),
        ]);
        const capacity = powerPlant.spec.electric_MW;
        const fraction = powerPlant.effectiveness();
        write(output, `${number.format(capacity * fraction)} / ${capacity} MW`);
        write(mode, fraction === 0 ? 'NO OUTPUT' : fraction < 1 ? 'REDUCED' : 'ONLINE');
        mode.classList.toggle('warn', fraction < 1);
    };
}

function damageControl(rail: HTMLElement)
{
    const box = document.createElement('section');
    box.className = 'eng-box eng-control';
    box.innerHTML = `<header><strong>DAMAGE CTRL</strong><span>SIM H:MM:SS</span></header>
        <div><span>LAST HIT</span><b role="status"></b><span>CREW</span><b></b></div>
        <div><span>ACTIVE</span><b></b><span>NEXT</span><b></b></div>
        <div hidden><span>AIR</span><b></b><span>FUEL LEAK</span><b></b></div>
        <div hidden><span>EVAC</span><b></b><span>BLAST</span><b></b></div>`;
    const [hit, crew, active, next, air, leak, evacuation, blast] = box.querySelectorAll('b');
    rail.append(box);
    return (ship: SpaceShip, view: ShipView, fittings: SubSystem[], blastIn: number | null, evacIn: number | null) =>
    {
        const lost = ship.Destroyed;
        const first = lost ? undefined : firstRepair(fittings);
        const count = ship.blueprint.payload.crew;
        const status = ship.crew.status;
        write(hit, view.lastHit?.section.toUpperCase() ?? '—');
        hit.classList.toggle('warn', !!view.lastHit);
        write(crew, status === eCrewStatus.Dead ? 'ALL LOST' : `${count} ${status.toUpperCase()}`);
        crew.classList.toggle('warn', status !== eCrewStatus.Aboard);
        let jobs = 0;
        if (first) for (const unit of fittings) if (unit.repair_s > 0) jobs++;
        write(active, lost ? 'HALTED' : String(jobs));
        write(next, first ? `${EquipmentLabels[first.spec.installationId].Code} ${workClock(first.repair_s)}` : '—');
        active.classList.toggle('warn', lost || !!first);
        next.classList.toggle('warn', !!first);
        const leak_tph = leakRate(ship) * 3600;
        air.parentElement!.hidden = lost || (ship.air >= 1 && !leak_tph);
        write(air, `${Math.floor(ship.air * 100)}%`);
        write(leak, `${number.format(leak_tph)} T/H`);
        evacuation.parentElement!.hidden = blastIn === null && evacIn === null;
        write(evacuation, evacIn === null ? '—' : workClock(evacIn));
        write(blast, blastIn === null ? '—' : workClock(blastIn));
    };
}

function equipmentRow(unit: SubSystem, select: (item: Selection) => void, toggle: (unit: SubSystem) => void)
{
    const row = document.createElement('div');
    row.className = 'eng-unit';
    row.innerHTML = `<button type="button" class="eng-pick">
        <span></span><span></span><span></span><span></span><b></b><b></b></button>
        <button type="button" class="eng-switch"></button>`;
    const [pick, sw] = row.querySelectorAll('button');
    const [name, model, mass, effect, state, time] = pick.children;
    const system = EquipmentLabels[unit.spec.installationId];
    name.textContent = system.Code;
    model.textContent = modelLabel(unit);
    mass.textContent = `${number.format(unit.installedMass())} T`;
    pick.title = `${system.Name} / ${unit.spec.model}\n${unit.spec.description}`;
    pick.onclick = () => select(unit);
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', `${system.Code} switch`);
    sw.title = system.Name;
    sw.onclick = () => toggle(unit);

    function update(ship: SpaceShip, selection: Selection)
    {
        const status = unit.status;
        const consequence = effectLabel(unit, ship.units);
        if (row.dataset.status !== status) row.dataset.status = status;
        if (pick.ariaCurrent !== String(selection === unit)) pick.ariaCurrent = String(selection === unit);
        write(effect, consequence);
        write(state, stateLabel(unit, ship.units));
        write(time, workLabel(unit.repair_s, !ship.Destroyed));
        row.classList.toggle('eng-suppressed', status === eUnitStatus.Normal && consequence !== '—');
        const on = !unit.switchedOff;
        if (sw.ariaChecked !== String(on)) sw.ariaChecked = String(on);
        const disabled = !switchable(ship, unit);
        if (sw.disabled !== disabled) sw.disabled = disabled;
        write(sw, on ? 'ON' : 'OFF');
    }
    return { row, update };
}

/** Only fitting changes rebuild the schematic. Section selection and switch state are independent. */
function schematic(parent: HTMLElement, ship: SpaceShip, select: (item: Selection) => void, toggle: (unit: SubSystem) => void)
{
    const { units } = ship;
    const frame = units.hull.structure;
    const sections = HULL_SECTIONS.filter(section => frame.spec.sectionIntegrity[section]);
    const fittings: SubSystem[] = [];
    const updates: ((ship: SpaceShip, selection: Selection) => void)[] = [];
    parent.replaceChildren();
    for (const section of sections)
    {
        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'eng-section';
        head.innerHTML = `<strong></strong><span></span><b></b><i><i></i></i>`;
        const [name, mass, value] = head.children;
        const bar = head.querySelector<HTMLElement>('i > i')!;
        name.textContent = section.toUpperCase();
        const info = sectionDetails(ship, section);
        mass.textContent = `${number.format(info.installed + info.frame)} T`;
        head.onclick = () => select(section);
        parent.append(head);
        updates.push((target, selected) =>
        {
            const points = target.units.hull.structure.sections[section] ?? 0;
            const maximum = info.maximum;
            write(value, `INTEGRITY   ${Math.ceil(points)} / ${Math.ceil(maximum)}`);
            const percent = `${(100 * points / maximum).toFixed(2)}%`;
            if (bar.style.width !== percent) bar.style.width = percent;
            if (head.ariaCurrent !== String(selected === section)) head.ariaCurrent = String(selected === section);
            head.classList.toggle('warn', points < maximum);
        });
        if (section === sections[0])
        {
            const labels = document.createElement('div');
            labels.className = 'eng-columns';
            labels.innerHTML = `<div><span>SYS</span><span>MODEL</span><span>MASS</span>
                <span>EFFECT</span><span>STATE</span><span>REPAIR</span></div><span>SW</span>`;
            parent.append(labels);
        }
        const deck = unitsInSection(units, section).filter(unit => unit !== frame);
        for (const unit of deck.sort((a, b) => a.spec.slot - b.spec.slot))
        {
            const { row, update } = equipmentRow(unit, select, toggle);
            parent.append(row);
            fittings.push(unit);
            updates.push(update);
        }
        parent.lastElementChild?.classList.add('end-deck');
    }
    return { sections, fittings, updates, ship };
}

export function createSupportStations(engineering: HTMLElement, toggle: (unit: SubSystem) => void)
{
    engineering.innerHTML = `<div class="eng-board">
        <section class="eng-map" aria-label="Ship schematic">
            <header><strong>SHIP SCHEMATIC</strong><span>BOW ▲</span></header>
            <div class="eng-decks"></div><footer>▼ DRIVE ▼</footer>
        </section>
        <aside class="eng-rail"></aside>
    </div>`;
    const decks = engineering.querySelector<HTMLElement>('.eng-decks')!;
    const rail = engineering.querySelector<HTMLElement>('.eng-rail')!;
    const updateOverview = overview(rail);
    const updateControl = damageControl(rail);
    const updateCard = createEquipmentCard(rail, move);
    let map: ReturnType<typeof schematic>;
    let current: Selection;
    let picked: Selection | undefined;

    function select(item: Selection): void
    {
        current = picked = item;
    }

    function options(): readonly Selection[]
    {
        return typeof current === 'string' ? map.sections : map.fittings;
    }

    function move(step: number): void
    {
        if (!map) return;
        const list = options();
        const next = list[list.indexOf(current) + step];
        if (next !== undefined) select(next);
    }

    document.addEventListener('keydown', event =>
    {
        if (engineering.hidden || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        if ((event.target as Element | null)?.closest?.('input, select, textarea, dialog, [role="dialog"]')) return;
        move(event.key === 'ArrowDown' ? 1 : -1);
        event.preventDefault();
    });

    return {
        updateEngineering(ship: SpaceShip, view: ShipView, model: IFlightReadout, blastIn: number | null, evacIn: number | null,
            docked: boolean): void
        {
            if (map?.ship !== ship)
            {
                map = schematic(decks, ship, select, toggle);
                picked = undefined;
            }
            current = picked ?? map.fittings.find(item => item.repair_s) ?? map.fittings.find(item => item.worn) ?? map.fittings[0] ?? eSection.Bow;
            const list = options();
            for (const update of map.updates) update(ship, current);
            updateOverview(ship, view, model);
            updateControl(ship, view, map.fittings, blastIn, evacIn);
            updateCard(ship, view, current, list.indexOf(current), list.length, docked);
        },
    };
}
