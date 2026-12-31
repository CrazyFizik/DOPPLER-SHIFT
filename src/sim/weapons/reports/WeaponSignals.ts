import type { Vec2 } from '../../vec';
import { eWeaponSignal, type eRoundEnd } from '../enums';

export interface IWeaponFlash
{
    readonly pos: Readonly<Vec2>;
    readonly own: { readonly weapon: number; readonly result: eRoundEnd.Burst | eRoundEnd.Intercepted } | null;
    readonly damaged: boolean;
    readonly defended: boolean;
}

export type WeaponSignal = { readonly sequence: number; readonly time: number } & (
    { readonly kind: eWeaponSignal.Fire } | ({ readonly kind: eWeaponSignal.Flash } & IWeaponFlash)
);

/** The last completed interval belongs to this bridge. The captain can read it before the next weapons phase. */
export class WeaponSignals
{
    private static readonly Empty: readonly WeaponSignal[] = Object.freeze([]);
    private _sequence = 0;
    private _events: WeaponSignal[] = [];
    private _published: readonly WeaponSignal[] | null = WeaponSignals.Empty;

    public get Current(): readonly WeaponSignal[]
    {
        return this._published ??= Object.freeze(this._events.slice());
    }

    public BeginStep(): void
    {
        this._events.length = 0;
        this._published = WeaponSignals.Empty;
    }

    public OpenFire(time: number): void
    {
        this._events.push(Object.freeze({ sequence: ++this._sequence, time, kind: eWeaponSignal.Fire }));
        this._published = null;
    }

    public Flash(time: number, flash: IWeaponFlash): void
    {
        this._events.push(Object.freeze({
            kind: eWeaponSignal.Flash, sequence: ++this._sequence, time,
            pos: Object.freeze({ ...flash.pos }), own: flash.own && Object.freeze({ ...flash.own }),
            defended: flash.defended, damaged: flash.damaged,
        }));
        this._published = null;
    }

    public Clone(): WeaponSignals
    {
        const copy = new WeaponSignals();
        copy._sequence = this._sequence;
        copy._events = this._events.slice();
        copy._published = this._published;
        return copy;
    }
}
