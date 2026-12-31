/** COM without its page: the mail, the card of the order in force and what they leave to each other. */
import { expect, test } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { eMissionStatus } from '../src/game/enums';
import { ComMessages } from '../src/ui/models/ComMessages';
import { StandingOrderReadout } from '../src/ui/models/StandingOrderReadout';

const run = () => createCeresRun(undefined, 20261231);

test('the order in force stands on its card alone, the mail holds the rest with the newest on top and the briefing last', () =>
{
    const r = run();
    const current = r.ceres.Current.Id;
    const order = r.missions.find(mission => mission.id === current)!;
    r.missions.push({ ...order, id: 900, title: 'OLD', posted_s: 100, closed_s: 4_000, status: eMissionStatus.Done },
        { ...order, id: 901, title: 'NEXT', posted_s: 5_000, status: eMissionStatus.Open });
    r.letters.push({ id: 1, time: 3_000, title: 'CONDUCT', body: ['Careful.'] });
    const mail = ComMessages.Read(r, 6_000, new Set());
    expect(mail.map(message => [message.Id, message.State])).toEqual([['m901', 'NEW'], ['l1', 'NEW'], ['m900', 'DONE'], ['brief', 'BRIEF']]);
    expect(mail[2].Note).toContain('Done 01:06:40');
    expect(ComMessages.Read(r, 6_000, new Set(['m901', 'l1'])).map(message => message.State)).toEqual(['OPEN', 'READ', 'DONE', 'BRIEF']);
});

test('the card names the order, the way to it and how much of it is flown', () =>
{
    const r = run();
    const card = StandingOrderReadout.Read(r, 0);
    expect(card).toMatchObject({ Serial: 'STANDING ORDER ' + r.ceres.Current.Id, Title: r.ceres.Current.Title, Link: 'MARS NET / LINKED', Alert: null });
    expect(card.Bar).toMatchObject({ Max: 100, Label: 'Approach' });
    expect(card.Progress).toMatch(/^GATE \d+%$/);
    r.over = true;
    expect(StandingOrderReadout.Read(r, 0).Link).toBe('NET OFFLINE');
});
