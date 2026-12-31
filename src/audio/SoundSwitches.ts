import { eSoundGroup } from './enums';

/** SETTINGS · SOUND. The choice is kept in the browser. Without storage both groups are on. */
export class SoundSwitches
{
    private static readonly Storage = 'doppler-shift.sound';

    private readonly _on: Record<eSoundGroup, boolean> = { [eSoundGroup.Hits]: true, [eSoundGroup.Signals]: true };
    private readonly _listeners: (() => void)[] = [];

    public constructor()
    {
        try
        {
            const saved = JSON.parse(globalThis.localStorage?.getItem(SoundSwitches.Storage) ?? '{}') as Partial<Record<eSoundGroup, unknown>>;
            for (const group of Object.values(eSoundGroup)) if (typeof saved[group] === 'boolean') this._on[group] = saved[group];
        }
        catch
        {
            // No storage, or a value that is not ours.
        }
    }

    public On(group: eSoundGroup): boolean
    {
        return this._on[group];
    }

    public Toggle(group: eSoundGroup): void
    {
        this._on[group] = !this._on[group];
        try
        {
            globalThis.localStorage?.setItem(SoundSwitches.Storage, JSON.stringify(this._on));
        }
        catch
        {
            // Not saved: it holds for this session.
        }
        for (const listener of this._listeners) listener();
    }

    public OnChange(listener: () => void): void
    {
        this._listeners.push(listener);
    }
}
