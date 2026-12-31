import { Key } from '../Key';
import type { IComRun } from '../models/IComRun';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

/** DISTRESS: the call for help on the open channel. It stands apart from the fleet's keys, because everybody hears it. */
export class DistressPanel implements IPanel<IComRun>
{
    public readonly Box: HTMLElement;
    private readonly _sos: Key;

    /** One press sends the call. */
    public constructor(send: () => void)
    {
        this.Box = PanelBox.Create('distress', 'DISTRESS').Box;
        this._sos = Key.Create({ Id: 'comm-sos', Label: 'SOS', Tip: 'Broadcast your position on the public distress channel. A rescue tug will match your drift to refuel and repair you.' });
        this._sos.Button.addEventListener('click', send);
        this.Box.append(this._sos.Button);
    }

    /** The key is lit while the beacon calls. A silent tug can still be busy with repairs or on its way home. */
    public Update(run: IComRun): void
    {
        this._sos.Show({ Enabled: !run.over && !run.duel.player.Destroyed && !run.sos && !run.tug, Lit: run.duel.player.beacon.On, Lamp: null });
    }
}
