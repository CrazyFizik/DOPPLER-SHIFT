import { expect, it } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { AiCaptain } from '../src/sim/ai/hunter';
import { eSection, eUnitStatus } from '../src/sim/ship/enums';
import type { SpaceShip } from '../src/sim/ship/spaceShip';
import { wear } from './fixtures/faults';

function Patrol()
{
    const run = createCeresRun(undefined, 7);
    const c = run.ceres;
    const group = run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup)!;
    const members = run.duel.encounter.ships.filter(s => group.members.includes(s.id));
    c.Update(CERES.review);
    const order = () => c.Empire.Order(group.id);
    expect(order()!.Duty).not.toBe(eDuty.Return);
    // Two ticks for the captain's request and the staff's answer.
    const review = (n: number) =>
    {
        c.Update(n * CERES.review);
        c.Update(n * CERES.review + 1);
    };
    return { run, c, group, members, order, review };
}

function berth(ship: SpaceShip, port: { pos: { x: number; y: number }; velocity?: { x: number; y: number } }): void
{
    ship.helm.s.pos = { ...port.pos };
    ship.helm.s.vel = { ...(port.velocity ?? { x: 0, y: 0 }) };
}

it('takes the whole group home for one worn fitting on a wing, repairs it and returns to duty', () =>
{
    const { run, c, members, order, review } = Patrol();
    const wing = members.find(s => s !== members[0])!;
    review(2);
    expect(order()!.Duty).not.toBe(eDuty.Return);
    wear(wing.units.avionics.radar);
    review(3);
    expect(order()).toMatchObject({ Duty: eDuty.Return, Offer: { Reason: 'Repair battle damage.' } });
    const port = run.map.bases[order()!.Offer.Port];
    const id = order()!.Id;
    const start = 3 * CERES.review + 2;
    for (let t = start; t <= start + CERES.serviceSeconds + 2 && order()?.Id === id; t++)
    {
        for (const ship of members) berth(ship, port);
        c.Update(t);
    }
    expect(order()?.Id).not.toBe(id);
    expect(wing.units.avionics.radar.status).toBe(eUnitStatus.Normal);
    expect(CeresYard.Worn(wing)).toBe(false);
});

it('finishes the encounter before it asks to go home', () =>
{
    const { members, order, review } = Patrol();
    const captain = members[0].controller as AiCaptain;
    let engaged = true;
    Object.defineProperty(captain, 'engaged', { get: () => engaged });
    wear(members[0].units.flight.rcs);
    review(2);
    expect(order()!.Duty).not.toBe(eDuty.Return);
    engaged = false;
    review(3);
    expect(order()!.Duty).toBe(eDuty.Return);
});

it('sends a ship home for a section past half its integrity, not for a scratch', () =>
{
    const { members, order, review } = Patrol();
    const frame = members[0].units.hull.structure;
    frame.SetIntegrityFraction(0.6);
    review(2);
    expect(order()!.Duty).not.toBe(eDuty.Return);
    frame.TakeHit(eSection.Bow, 0.25 * frame.SectionMaximum(eSection.Bow), 0);
    review(3);
    expect(order()!.Duty).toBe(eDuty.Return);
});

it('leaves the decision to the player', () =>
{
    const run = createCeresRun(undefined, 7);
    const order = run.ceres.Current.Id;
    wear(run.duel.player.units.avionics.radar);
    for (let n = 1; n <= 3; n++) run.ceres.Update(n * CERES.review);
    expect(run.ceres.Current.Id).toBe(order);
});
