import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { TORPEDO_TYPES, TorpedoCatalogue } from '../catalog/TorpedoCatalogue';
import { eRoundFormat } from '../enums';
import type { TorpedoType } from '../catalog/TorpedoBlueprint';
import { WEAPON_TUNING } from '../tuning';
import { TorpedoTube, type ITubeState } from './TorpedoTube';

type Manifest = Readonly<Partial<Record<TorpedoType, number>>>;
type BaySpec = UnitSpec & { readonly positions: number; readonly loadout: Manifest };

interface IBayState
{
    readonly format?: eRoundFormat;
    readonly aboard: Manifest;
    readonly tubes: readonly ITubeState[];
}

/** All the rounds aboard, including occupied positions. Only a successful release spends a round. */
export class MissionBay extends SubSystem<BaySpec>
{
    private _tubes: TorpedoTube[] = [];
    private _stores!: Record<TorpedoType, number>;
    private _families: readonly TorpedoType[] = [];
    private _tubeView: readonly ITubeState[] | null = null;
    private _storeView: Readonly<Record<TorpedoType, number>> | null = null;

    public constructor(spec: BaySpec)
    {
        super(spec);
        this.Issue(spec.loadout);
    }

    public get Total(): number
    {
        return TORPEDO_TYPES.reduce((total, type) => total + this.Aboard(type), 0);
    }

    public get Tubes(): readonly ITubeState[]
    {
        return this._tubeView ??= Object.freeze(this._tubes.map(tube => tube.State));
    }

    public get Stores(): Readonly<Record<TorpedoType, number>>
    {
        return this._storeView ??= Object.freeze({ ...this._stores });
    }

    public get Families(): readonly TorpedoType[] { return this._families; }

    public Aboard(type: TorpedoType): number
    {
        let count = this._stores[type];
        for (const tube of this._tubes) if (tube.State.loaded === type) count++;
        return count;
    }

    public Missing(type: TorpedoType): number
    {
        return Math.max(0, (this.spec.loadout[type] ?? 0) - this.Aboard(type));
    }

    /** Commission a scenario or restore an exact load. Counts include the selected tube contents. */
    public Issue(counts: Manifest, positions?: readonly ITubeState[]): void
    {
        const stores = Object.fromEntries(TORPEDO_TYPES.map(type => [type, counts[type] ?? 0])) as Record<TorpedoType, number>;
        for (const count of Object.values(stores))
            if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid torpedo count');
        const families = TORPEDO_TYPES.filter(type => (this.spec.loadout[type] ?? 0) > 0 || stores[type] > 0);
        if (positions && positions.length !== this.spec.positions) throw new RangeError('Load does not match tube count');
        const next = TORPEDO_TYPES.filter(type => stores[type] > 0);
        const tubes: TorpedoTube[] = [];
        for (let index = 0; index < this.spec.positions; index++)
        {
            const scheduled = positions?.[index];
            const loaded = scheduled ? scheduled.loaded : next.shift() ?? null;
            const load = scheduled?.load ?? loaded ?? families[0] ?? TORPEDO_TYPES[0];
            const readyAt = scheduled?.readyAt ?? 0;
            if (!TORPEDO_TYPES.includes(load) || !(readyAt >= 0) || (loaded !== null && (load !== loaded || !stores[loaded])))
                throw new RangeError('Invalid tube load');
            if (loaded)
            {
                stores[loaded]--;
                if (!positions && stores[loaded] > 0) next.push(loaded);
            }
            tubes.push(new TorpedoTube({ load, loaded, readyAt }));
        }
        this._tubes = tubes;
        this._stores = stores;
        this._families = Object.freeze(families);
        this._tubeView = null;
        this._storeView = null;
    }

    /** The berth may deliver only missing rounds. A delivery never completes a feed. */
    public Receive(type: TorpedoType, count: number): number
    {
        if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid torpedo delivery');
        const received = Math.min(count, this.Missing(type));
        if (received)
        {
            this._stores[type] += received;
            this._storeView = null;
        }
        return received;
    }

    public Select(index: number, type: TorpedoType): void
    {
        const tube = this._tubes[index];
        if (!tube || tube.State.load === type || !TORPEDO_TYPES.includes(type)) return;
        const returned = tube.Select(type);
        if (returned)
        {
            this._stores[returned]++;
            this._storeView = null;
        }
        this._tubeView = null;
    }

    public TryRelease(index: number, expected: TorpedoType, time: number): TorpedoType | null
    {
        const tube = this._tubes[index];
        if (!tube || tube.State.loaded !== expected || !(time >= tube.State.readyAt) || this.effectiveness() <= 0) return null;
        this._tubeView = null;
        return tube.Release();
    }

    /** Service after all launch attempts, in ascending tube order. */
    public Update(time: number): void
    {
        const scale = this.effectiveness();
        if (scale <= 0) return;
        for (const tube of this._tubes)
        {
            const { load, loaded } = tube.State;
            if (loaded !== null || this._stores[load] <= 0) continue;
            this._stores[load]--;
            tube.Feed(time + WEAPON_TUNING.tubes.reload_s / scale);
            this._tubeView = null;
            this._storeView = null;
        }
    }

    public Snapshot(): IBayState
    {
        const aboard = Object.fromEntries(this._families.map(type => [type, this.Aboard(type)]));
        return Object.freeze({ format: eRoundFormat.Split, aboard: Object.freeze(aboard), tubes: this.Tubes });
    }

    /** Remap both sides of a reload together, before replacing any live stock. */
    public RestoreStock(state: IBayState): void
    {
        const family = (type: TorpedoType): TorpedoType => TorpedoCatalogue.SavedFamily(type, state.format);
        const counts = Object.fromEntries((Object.keys(state.aboard) as TorpedoType[])
            .map(type => [family(type), state.aboard[type]]));
        this.Issue(counts, state.tubes.map(tube => ({
            load: family(tube.load), loaded: tube.loaded === null ? null : family(tube.loaded), readyAt: tube.readyAt,
        })));
    }

    public override copy(): MissionBay
    {
        const copy = this.copyStateTo(new MissionBay(this.spec));
        copy.RestoreStock(this.Snapshot());
        copy._families = this._families;
        return copy;
    }
}
