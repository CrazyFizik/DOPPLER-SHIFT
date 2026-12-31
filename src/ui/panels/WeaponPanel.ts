import type { weaponControls } from '../../game/contactSelection';
import type { eShotWorth } from '../../game/enums';
import type { ShipView } from '../../sim/ship/view';
import type { TorpedoType } from '../../sim/weapons/catalog/TorpedoBlueprint';
import { Dom } from '../Dom';
import { eKeyLamp } from '../enums';
import { Key } from '../Key';
import { TubeReadout } from '../models/TubeReadout';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';
import { TubeKey } from './TubeKey';

export interface IWeaponModel
{
    readonly View: ShipView;
    readonly Controls: ReturnType<typeof weaponControls>;
    /** How good the best shot is that can leave now, or `null` when none can. */
    readonly Worth: eShotWorth | null;
}

export interface IWeaponOrders
{
    Fire(tube: number): void;
    Load(tube: number, type: TorpedoType): void;
}

/** The tubes and SALVO. NAV has a grid of keys, WPN a row for each tube with its loader. */
export class WeaponPanel implements IPanel<IWeaponModel>
{
    public readonly Box: HTMLElement;
    /** SALVO reacts to the press and not to the click, so the page's input needs the key itself. */
    public readonly Salvo: Key;
    private readonly _tubes: HTMLElement;
    private readonly _keys: TubeKey[] = [];
    private readonly _state = Dom.Make('div', 'weapon-state');

    public constructor(private readonly _loaders: boolean, private readonly _orders: IWeaponOrders)
    {
        this.Box = PanelBox.Create(_loaders ? 'weapons' : 'weapon', _loaders ? 'WEAPONS' : 'WEAPON CONTROL').Box;
        this._tubes = Dom.Make('div', _loaders ? 'tube-rows' : 'tube-keys');
        this.Salvo = Key.Create({ Shortcut: 'space', Label: 'SALVO', State: true, Tip: '' });
        this.Salvo.Button.classList.add('salvo-key');
        this.Salvo.Button.dataset.role = 'fire';
        this.Box.append(this._tubes, this.Salvo.Button, this._state);
    }

    public Update({ View: view, Controls: controls, Worth: worth }: IWeaponModel): void
    {
        const count = view.weapons.tubeReadyIn.length;
        while (this._keys.length > count) this._keys.pop()!.Root.remove();
        while (this._keys.length < count)
        {
            const tube = this._keys.length;
            const key = new TubeKey(tube, () => this._orders.Fire(tube), this._loaders ? type => this._orders.Load(tube, type) : undefined);
            this._keys.push(key);
            this._tubes.append(key.Root);
        }
        for (const [tube, key] of this._keys.entries()) key.Update(view, TubeReadout.Read(view, controls, tube));

        const allowed = controls.salvoAllowed;
        const busy = view.weapons.salvo || controls.loading && !allowed;
        this.Salvo.Show({ Enabled: allowed, Lit: allowed, State: `${controls.readyForTarget} RDY`,
            Lamp: TubeReadout.BayOut(view) ? eKeyLamp.Fail : busy ? eKeyLamp.Busy : null });
        this.Salvo.Tip = allowed ? 'Fire every ready tube at the selected track, one after another. A tube key fires that tube alone.' : controls.fireReason;
        Dom.Text(this._state, worth && allowed ? 'SHOT ' + worth : controls.state);
        Dom.Attribute(this._state, 'data-ready', allowed ? 'on' : 'off');
        Dom.Attribute(this._state, 'data-worth', allowed ? worth : null);
        Dom.Title(this._state, worth && allowed ? 'What a captain expects of this shot now: GOOD two thirds of the warhead or more, POOR less than one third'
            : controls.fireReason);
    }
}
