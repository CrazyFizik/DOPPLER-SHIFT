import { eCeresRequest } from '../../game/ceres/enums';
import { CERES } from '../../game/ceres/tuning';
import { ShipRating } from '../../sim/ai/ShipRating';
import { sideNames } from '../../sim/factions';
import { eSide } from '../../sim/ship/enums';
import { Dom } from '../Dom';
import { Key } from '../Key';
import type { IComRun } from '../models/IComRun';
import { StandingOrderReadout } from '../models/StandingOrderReadout';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface IRegistryModel
{
    readonly Run: IComRun;
    readonly Time: number;
}

/** PORT REGISTRY: the ships under way, whose cargo they carry, and what the fleet can pay for. */
export class RegistryPanel implements IPanel<IRegistryModel>
{
    public readonly Box: HTMLElement;
    private readonly _board = Dom.Make('div', 'sailings');
    private readonly _ledger = Dom.Make('p', 'ledger');
    private _shown = '';

    public constructor()
    {
        const { Box: box, Heading: heading } = PanelBox.Create('registry', 'PORT REGISTRY');
        this.Box = box;
        heading.append(Dom.Make('small', '', 'ACTIVE SAILINGS'));
        box.append(this._board, this._ledger);
    }

    public Update({ Run: run, Time: time }: IRegistryModel): void
    {
        const sector = run.ceres;
        const linked = sector.Connected && !run.over;
        const yard = StandingOrderReadout.Refit(run, time);
        const depot = sector.Depot(run.duel.player);
        const stores = yard || `${depot.name.toUpperCase()} ${sector.Market.Stock(depot.id)} LOTS`;
        const ledger = linked ? `FLEET ${sector.Market.Balance(eSide.Blue)} CR / ${stores} / REFIT ${CERES.serviceCost} CR + 1 LOT` : yard || 'NO LEDGER LINK';
        Dom.Text(this._ledger, `${run.docked ? 'ALONGSIDE / ' : ''}F11 RATING ${ShipRating.Available(run.duel.player)} / ${ledger}`);
        this.UpdateBoard(run, time, linked);
    }

    /** The rows are rebuilt only when a ship, a certificate or a delay changes. */
    private UpdateBoard(run: IComRun, time: number, linked: boolean): void
    {
        const sector = run.ceres;
        const ships = sector.Sailings;
        const shown = linked + '/' + ships.map(ship => [ship.Id, sector.Certificate(ship.Id), sector.CanDivert(ship.Id), time > ship.Due].join('-')).join();
        if (this._shown === shown) return;
        this._shown = shown;
        this._board.replaceChildren();
        if (ships.length === 0) this._board.textContent = linked ? 'NO CURRENT SAILINGS' : 'REGISTRY LINK LOST';
        for (const ship of ships)
        {
            const bases = sector.Chart.Map.bases;
            const name = Dom.Make('span', '', `#${ship.Id} ${ship.Name.split(' ')[0].toUpperCase()}`);
            name.title = ship.Name;
            const line = Dom.Make('span', '', `${bases[ship.From].name.toUpperCase()} → ${bases[ship.To].name.toUpperCase()}${time > ship.Due ? ' / LATE' : ''}`);
            const side = sector.Certificate(ship.Id);
            const status = Dom.Make('strong', '', side === null ? 'SEALED' : side === eSide.Neutral ? 'CIVIL' : sideNames(side).label);
            status.dataset.flag = side ?? '';
            const row = Dom.Make('div');
            row.append(name, line, status, RegistryPanel.Action(run, ship.Id, side));
            this._board.append(row);
        }
    }

    private static Action(run: IComRun, id: number, side: eSide | null): HTMLButtonElement
    {
        const sector = run.ceres;
        const label = side === null ? 'VERIFY' : side === eSide.Red ? 'DIVERT' : 'FILED';
        const tip = side === null ? 'Ask port control to verify this cargo.'
            : side === eSide.Red ? 'Confirmed military charter. Divert a nearby unprotected passage.' : 'Protected traffic';
        const key = Key.Create({ Label: label, Tip: tip });
        key.Show({ Enabled: side === null || sector.CanDivert(id), Lit: null, Lamp: null });
        key.Button.addEventListener('click', () =>
        {
            if (side === null) sector.Request(eCeresRequest.Verify, id);
            else sector.Divert(id);
        });
        return key.Button;
    }
}
