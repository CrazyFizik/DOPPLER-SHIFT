import { eMissionStatus } from '../../game/enums';
import type { Letter, Mission } from '../../game/sector';
import { sideNames } from '../../sim/factions';
import { eSide } from '../../sim/ship/enums';
import { clockText } from '../clockText';
import type { IComRun } from './IComRun';

export interface IComMessage
{
    readonly Id: string;
    /** Ship time of arrival, s. */
    readonly Time: number;
    /** NEW, OPEN, DONE, FAILED, RELIEVED, READ or BRIEF. */
    readonly State: string;
    readonly Title: string;
    readonly Reward: string;
    readonly Body: readonly string[];
    readonly Note: string;
}

/** The mail of the ship, the newest first. The order in force has a card of its own and is not repeated here. */
export class ComMessages
{
    public static readonly Brief = 'brief';

    private constructor() {}

    public static Read(run: IComRun, time: number, seen: ReadonlySet<string>): readonly IComMessage[]
    {
        const current = run.ceres.Current.Id;
        const mail = [
            ...run.missions.filter(mission => mission.id !== current).map(mission => ComMessages.Order(mission, time, seen)),
            ...run.letters.map(letter => ComMessages.Letter(letter, seen)),
        ];
        return [...mail.sort((a, b) => b.Time - a.Time), ComMessages.Briefing()];
    }

    private static Order(mission: Mission, time: number, seen: ReadonlySet<string>): IComMessage
    {
        const id = 'm' + mission.id;
        const states: Record<eMissionStatus, string> = {
            [eMissionStatus.Open]: seen.has(id) ? 'OPEN' : 'NEW', [eMissionStatus.Done]: 'DONE',
            [eMissionStatus.Failed]: 'FAILED', [eMissionStatus.Relieved]: 'RELIEVED',
        };
        const state = states[mission.status];
        const notes: string[] = [];
        if (mission.marker) notes.push('On NAV: ' + mission.marker);
        if (mission.deadline_s !== undefined && mission.status === eMissionStatus.Open)
            notes.push(`${Math.max(0, Math.ceil((mission.deadline_s - time) / 60))} min left`);
        if (mission.closed_s !== undefined) notes.push(`${state[0]}${state.slice(1).toLowerCase()} ${clockText(mission.closed_s)}`);
        return { Id: id, Time: mission.posted_s, State: state, Title: mission.title, Reward: mission.reward ? '+' + mission.reward : '',
            Body: [mission.detail], Note: notes.join(' / ') };
    }

    /** A letter from Fleet Command, for example a warning about conduct. */
    private static Letter(letter: Letter, seen: ReadonlySet<string>): IComMessage
    {
        const id = 'l' + letter.id;
        return { Id: id, Time: letter.time, State: seen.has(id) ? 'READ' : 'NEW', Title: letter.title, Reward: '', Body: letter.body, Note: '' };
    }

    private static Briefing(): IComMessage
    {
        const own = sideNames(eSide.Blue);
        const foe = sideNames(eSide.Red);
        return {
            Id: ComMessages.Brief, Time: 0, State: 'BRIEF', Title: `${own.name.toUpperCase()} / CERES STATION`, Reward: '',
            Body: [
                `F11 Burevestnik, you have independent command. The ${own.name} wants the water trade. Keep our passage open. Request permission to change objective or withdraw.`,
                'Plot the order on NAV and confirm GO TO. MAP shows the whole sector and lets you plan a route. At ×60 on NAV and WPN an hour takes a minute.',
                'Report a contact or finish the watch, then send COMPLETE. NEARBY asks for a local posting. RETASK leaves the destination to command.',
                `Check cargo on the port registry. Only verified ${foe.adjective} freight may be diverted. Approach within 9,000 km and get a local identification. A new voyage needs a fresh check.`,
                `For service, hold within 1,000 km of a ${own.adjective} or free berth at up to 0.32 km/s relative speed for half an hour. Each refit costs one supply lot and two fleet credits.`,
            ],
            Note: 'Fleet calls are private. The transponder announces your identity in public.',
        };
    }
}
