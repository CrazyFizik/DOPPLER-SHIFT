import type { TorpedoType } from '../catalog/TorpedoBlueprint';

export interface ITubeState
{
    readonly load: TorpedoType;
    readonly loaded: TorpedoType | null;
    readonly readyAt: number;
}

/** The item counts against stock from the beginning of a feed. */
export class TorpedoTube
{
    private _state: ITubeState;

    public constructor(state: ITubeState)
    {
        this._state = Object.freeze({ ...state });
    }

    public get State(): ITubeState { return this._state; }

    public Select(type: TorpedoType): TorpedoType | null
    {
        const previous = this._state.loaded;
        this._state = Object.freeze({ load: type, loaded: null, readyAt: this._state.readyAt });
        return previous;
    }

    public Feed(readyAt: number): void
    {
        const load = this._state.load;
        this._state = Object.freeze({ load, loaded: load, readyAt });
    }

    public Release(): TorpedoType | null
    {
        const loaded = this._state.loaded;
        this._state = Object.freeze({ ...this._state, loaded: null });
        return loaded;
    }
}
