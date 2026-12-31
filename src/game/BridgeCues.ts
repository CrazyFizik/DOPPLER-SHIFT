import type { Encounter } from '../sim/ship/encounter';
import type { Vec2 } from '../sim/vec';
import type { WeaponSignal } from '../sim/weapons/reports/WeaponSignals';
import { eRoundEnd, eWeaponSignal } from '../sim/weapons/enums';
import type { CombatFeedbackEntry } from './combatFeedback';

export interface IPlotFlash
{
    readonly pos: Readonly<Vec2>;
    readonly time: number;
    readonly danger: boolean;
    readonly reactor: boolean;
}

/** A single presentation pass. Sound and the frame border may combine cues. The map retains each position. */
export interface IBridgeCues
{
    readonly reset: boolean;
    readonly flashes: readonly IPlotFlash[];
    readonly fire: boolean;
    readonly defence: boolean;
    readonly lost: boolean;
    readonly hit: boolean;
    readonly damage: boolean;
    readonly warning: boolean;
}

/** Consume local signals once, even with an unchanged simulation clock or a full bridge log. */
export class BridgeCues
{
    private _scene: object | null = null;
    private _observer = -1;
    private _signal = 0;
    private _report = 0;
    private readonly _reactors = new Set<number>();

    public Read(scene: Pick<Encounter, 'blasts'>, observer: number, signals: readonly WeaponSignal[],
        reports: readonly CombatFeedbackEntry[]): IBridgeCues
    {
        const reset = this._scene !== scene || this._observer !== observer;
        if (reset)
        {
            this._scene = scene;
            this._observer = observer;
            this._signal = this._report = 0;
            this._reactors.clear();
        }

        const flashes: IPlotFlash[] = [];
        let fire = false;
        let defence = false;
        let lost = false;
        let hit = false;
        let damage = false;
        let warning = false;
        for (const signal of signals)
        {
            if (signal.sequence <= this._signal) continue;
            this._signal = signal.sequence;
            if (signal.kind === eWeaponSignal.Fire)
            {
                fire = true;
                continue;
            }
            const down = signal.own?.result === eRoundEnd.Intercepted;
            lost ||= down;
            hit ||= signal.own?.result === eRoundEnd.Burst;
            defence ||= signal.defended;
            damage ||= signal.damaged;
            flashes.push({ pos: signal.pos, time: signal.time, danger: signal.damaged || down, reactor: false });
        }

        for (const blast of scene.blasts)
        {
            if (this._reactors.has(blast.shipId)) continue;
            this._reactors.add(blast.shipId);
            if (blast.SeenBy(observer)) flashes.push({ pos: blast.pos, time: blast.time, danger: false, reactor: true });
        }

        // Non-weapon damage and receiver warnings still have their own bridge reports.
        for (let i = reports.length - 1; i >= 0 && reports[i].id > this._report; i--)
        {
            damage ||= reports[i].kind === 'damage';
            warning ||= reports[i].kind === 'launch-warning' || reports[i].kind === 'seeker-warning';
        }
        this._report = reports.at(-1)?.id ?? this._report;
        return { reset, flashes, fire, defence, lost, hit, damage, warning };
    }
}
