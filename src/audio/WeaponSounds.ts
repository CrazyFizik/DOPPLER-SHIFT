import type { IBridgeCues } from '../game/BridgeCues';
import { PdsRattle } from './PdsRattle';

/** The local weapon console. Notes run on the audio clock, including at high time compression. */
export class WeaponSounds
{
    private readonly _fire: AudioBuffer;
    private readonly _playing = new Set<AudioScheduledSourceNode>();
    private _lastOpening = -Infinity;

    public constructor(private readonly _audio: AudioContext)
    {
        this._fire = PdsRattle.Create(_audio);
    }

    public Play(cues: IBridgeCues): void
    {
        if (cues.reset) this.Silence();
        const now = this._audio.currentTime;
        if (cues.damage)
        {
            this.Silence();
            this.Damage(now);
            return;
        }
        if (cues.fire) this.OpenFire(now);
        if (cues.lost) this.ShotDown(now);
        else if (cues.defence) this.Intercept(Math.max(now, this._lastOpening + 0.24));
        else if (cues.hit) this.OutgoingHit(now);
    }

    public Silence(): void
    {
        this._lastOpening = -Infinity;
        for (const voice of this._playing) voice.stop();
        this._playing.clear();
    }

    /** One structure-borne rattle regardless of how many mounts opened together. */
    private OpenFire(at: number): void
    {
        this._lastOpening = at;
        const sound = this._audio.createBufferSource();
        sound.buffer = this._fire;
        this.Connect(sound, 1);
        sound.start(at);
    }

    private Intercept(at: number): void
    {
        this.Note('sine', 742, 742, at, 0.097, 0.048);
        this.Note('sine', 994, 994, at + 0.11, 0.22, 0.06);
    }

    private ShotDown(at: number): void
    {
        this.Note('sine', 566, 559, at, 0.103, 0.062);
        this.Note('sine', 412, 392, at + 0.119, 0.27, 0.067);
    }

    private OutgoingHit(at: number): void
    {
        this.Note('sine', 1400, 1050, at, 0.18, 0.08);
        this.Note('sine', 1250, 940, at + 0.25, 0.22, 0.028);
    }

    private Damage(at: number): void
    {
        this.Note('triangle', 240, 90, at, 0.42, 0.09);
    }

    private Connect(source: AudioScheduledSourceNode, volume: number): GainNode
    {
        const gain = this._audio.createGain();
        gain.gain.value = volume;
        source.connect(gain);
        gain.connect(this._audio.destination);
        this._playing.add(source);
        source.onended = () =>
        {
            this._playing.delete(source);
            source.disconnect();
            gain.disconnect();
        };
        return gain;
    }

    private Note(type: OscillatorType, from: number, to: number, at: number, length: number, peak: number): void
    {
        const end = at + length;
        const note = this._audio.createOscillator();
        note.type = type;
        note.frequency.setValueAtTime(from, at);
        note.frequency.exponentialRampToValueAtTime(to, end);
        const envelope = this.Connect(note, 0.001).gain;
        envelope.setValueAtTime(0.001, at);
        envelope.exponentialRampToValueAtTime(peak, at + 0.012);
        envelope.exponentialRampToValueAtTime(0.001, end);
        note.start(at);
        note.stop(end);
    }
}
