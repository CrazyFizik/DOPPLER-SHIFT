import type { weaponControls } from '../../game/contactSelection';
import type { ShipView } from '../../sim/ship/view';
import type { TorpedoType } from '../../sim/weapons/catalog/TorpedoBlueprint';
import { TorpedoCatalogue } from '../../sim/weapons/catalog/TorpedoCatalogue';
import { ContactReadout } from '../ContactReadout';
import { eKeyLamp } from '../enums';
import type { IKeyState } from '../Key';

type WeaponControls = ReturnType<typeof weaponControls>;

/** One tube as its key shows it. A key is lit only when pressing it can fire. */
export class TubeReadout
{
    private constructor(
        public readonly Key: IKeyState,
        /** The round in the tube, or the one its loader will feed. */
        public readonly Code: string,
        public readonly Status: string,
        public readonly Tip: string,
        public readonly Loader: TorpedoType,
        /** The tube still holds another type than its loader feeds. */
        public readonly Changing: boolean,
    ) {}

    public static BayOut(view: ShipView): boolean
    {
        return view.weapons.bayEffectiveness <= 0 || view.shipStatus.destroyed;
    }

    public static Read(view: ShipView, controls: WeaponControls, tube: number): TubeReadout
    {
        const weapons = view.weapons;
        const load = weapons.tubeLoads[tube];
        const loader = weapons.tubeLoaders[tube];
        const remaining = weapons.tubeReadyIn[tube];
        const out = TubeReadout.BayOut(view);
        const empty = !out && !load && weapons.stores[loader] <= 0;
        const loading = !out && !empty && (!load || remaining > 0);
        const ready = !out && !empty && !loading;
        const fires = controls.tubeFires[tube];
        const queued = ready && weapons.tubeQueued[tube];
        // A round with no channel to the selected contact: the key is amber and does not fire.
        const blocked = !queued && !empty && !out && controls.tubeNoChannel[tube];
        const waiting = loading && controls.tubeEngages[tube];
        const inhibit = blocked && ready ? controls.inhibits[tube] : null;
        const status = out ? 'OFF' : empty ? 'EMPTY' : loading ? remaining > 0 ? ContactReadout.Duration(Math.ceil(remaining)) : 'LOAD'
            : inhibit?.code ?? (queued ? 'QUEUED' : 'RDY');
        const code = TorpedoCatalogue.Get(load ?? loader, weapons.tubeSize).code;
        const detail = queued ? 'Waiting for launch interval' : inhibit ? inhibit.detail : ready && !fires ? controls.fireReason : status;
        const lamp = out ? eKeyLamp.Fail : queued || blocked || waiting ? eKeyLamp.Busy : null;
        return new TubeReadout({ Enabled: fires, Lit: fires, Lamp: lamp }, code, status, `Tube ${tube + 1} / ${code} / ${detail}`,
            loader, load !== null && load !== loader);
    }
}
