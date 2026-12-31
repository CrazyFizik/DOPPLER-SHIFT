import type { ContactSelection } from '../../game/contactSelection';
import type { ITugMark } from '../../game/sector';
import type { Base } from '../../game/sectorMap';
import type { ShipView } from '../../sim/ship/view';
import { Dom } from '../Dom';
import { eBridgeStation } from '../enums';
import { NAV_BLANK_CARD, navContactDetails } from '../navContactCard';
import { WPN_BLANK_CARD, wpnContactDetails } from '../wpnContactCard';
import { ContactCard } from './ContactCard';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface ITargetModel
{
    readonly View: ShipView;
    readonly Selected: ContactSelection;
    readonly Station: eBridgeStation;
    readonly Bases: readonly Base[];
    readonly Tug: ITugMark | null;
}

/** TARGET: what is known of the selected contact. Each station has its own card. */
export class TargetPanel implements IPanel<ITargetModel>
{
    public readonly Box: HTMLElement;
    private readonly _body = Dom.Make('div');
    private readonly _nav: ContactCard;
    private readonly _weapon: ContactCard;

    public constructor()
    {
        const { Box: box, Heading: heading } = PanelBox.Create('target', 'TARGET');
        this.Box = box;
        const badge = Dom.Make('span');
        badge.id = 'hud-nav-contact-id';
        badge.hidden = true;
        heading.append(badge);
        this._body.id = 'hud-target';
        box.append(this._body);
        this._nav = new ContactCard('nav-contact-details', NAV_BLANK_CARD, badge);
        this._weapon = new ContactCard('wpn-contact-details', WPN_BLANK_CARD, badge);
    }

    public Update({ View: view, Selected: selected, Station: station, Bases: bases, Tug: tug }: ITargetModel): void
    {
        const nav = station === eBridgeStation.Navigation;
        const card = nav ? this._nav : this._weapon;
        if (card.Body.parentElement !== this._body) this._body.replaceChildren(card.Body);
        card.Update(nav ? navContactDetails(view, selected, bases, tug) : wpnContactDetails(view, selected));
    }
}
