/** Five damped mechanical clicks, motor noise and vibration through the hull. Build once per audio context. */
export class PdsRattle
{
    private static readonly Tau = 2 * Math.PI;
    private static readonly Taps = [0.023, 0.071, 0.119, 0.165, 0.210];
    private static readonly Levels = [1, 0.62, 0.79, 0.61, 0.58];
    private readonly _samples: Float64Array;
    private _seed = 70273;
    private readonly _brush: (sample: number) => number;

    private constructor(private readonly _rate: number)
    {
        this._samples = new Float64Array(this.Index(0.485));
        this._brush = this.Band(1840, 0.8);
    }

    public static Create(audio: AudioContext): AudioBuffer
    {
        const synth = new PdsRattle(audio.sampleRate);
        synth.Motor();
        synth.Strikes();
        synth.Ring();
        synth.Finish();
        const buffer = audio.createBuffer(1, synth._samples.length, audio.sampleRate);
        buffer.getChannelData(0).set(synth._samples);
        return buffer;
    }

    private Index(seconds: number): number { return Math.round(seconds * this._rate); }

    // Local audio noise. Neither the number of shots nor sound settings can affect a simulation draw.
    private Noise(): number
    {
        this._seed = (Math.imul(this._seed, 1664525) + 1013904223) >>> 0;
        return this._seed / 2147483648 - 1;
    }

    private Band(hz: number, quality: number): (sample: number) => number
    {
        const w = PdsRattle.Tau * hz / this._rate;
        const alpha = Math.sin(w) / (2 * quality);
        const b = alpha / (1 + alpha);
        const d = 2 * Math.cos(w) / (1 + alpha);
        const c = (1 - alpha) / (1 + alpha);
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        return sample =>
        {
            const filtered = b * (sample - x2) + d * y1 - c * y2;
            x2 = x1;
            x1 = sample;
            y2 = y1;
            y1 = filtered;
            return filtered;
        };
    }

    private Layer(offset: number, duration: number, waveform: (time: number) => number): void
    {
        const start = this.Index(offset);
        const length = Math.min(this.Index(duration), this._samples.length - start);
        for (let i = 0; i < length; i++)
        {
            const t = i / this._rate;
            this._samples[start + i] += waveform(t) * Math.min(1, (duration - t) / 0.009);
        }
    }

    private Motor(): void
    {
        const motor = this.Band(350, 0.9);
        this.Layer(0.002, 0.29, t =>
        {
            const gain = (1 - Math.exp(-t / 0.012)) * Math.exp(-t / 0.16);
            return gain * (0.09 * motor(this.Noise()) + 0.041 * this._brush(this.Noise())
                + 0.016 * Math.sin(PdsRattle.Tau * (112 * t + 142 * t * t)));
        });
    }

    private Strikes(): void
    {
        const chamber = this.Band(850, 2);
        for (const [index, start] of PdsRattle.Taps.entries())
        {
            const level = PdsRattle.Levels[index];
            const body = this.Band(580, 1.8);
            const bite = this.Band(2580, 0.75);
            const rattle = this.Band(3250, 4.6);
            const offset = 1 + 0.022 * this.Noise();
            this.Layer(start, 0.238, t =>
            {
                const noise = this.Noise();
                const phase = PdsRattle.Tau * t * offset;
                const strike = (0.48 * body(noise) + 0.19 * bite(noise) + 0.13 * rattle(noise)) * Math.exp(-t / 0.012);
                const low = 0.14 * Math.sin(116 * phase + PdsRattle.Tau * 0.63 * (1 - Math.exp(-t / 0.004))) * Math.exp(-t / 0.039);
                const shell = 0.099 * Math.sin(242 * phase) * Math.exp(-t / 0.043)
                    + 0.039 * Math.sin(431 * phase) * Math.exp(-t / 0.066)
                    + 0.023 * Math.sin(761 * phase) * Math.exp(-t / 0.048);
                return (1 - Math.exp(-t / 0.0006)) * level * (strike + low + shell);
            });
            this.Layer(start + 0.021, 0.070, t => level * (1 - Math.exp(-t / 0.00045))
                * (0.128 * chamber(this.Noise()) + 0.032 * Math.sin(PdsRattle.Tau * t * 995)) * Math.exp(-t / 0.009));
        }
    }

    private Ring(): void
    {
        this.Layer(0.256, 0.174, t => (1 - Math.exp(-t / 0.0005))
            * (0.1 * this._brush(this.Noise()) + 0.037 * Math.sin(PdsRattle.Tau * t * 324)) * Math.exp(-t / 0.02));
        const hull = this.Band(149, 3.8);
        this.Layer(0.028, 0.45, t => (1 - Math.exp(-t / 0.012)) * Math.exp(-t / 0.135)
            * (0.25 * hull(this.Noise()) + 0.036 * Math.sin(PdsRattle.Tau * (89 + 15 * Math.exp(-t / 0.1)) * t)));
    }

    private Finish(): void
    {
        const samples = this._samples;
        const resonance = this.Band(165, 1.7);
        let peak = 0, energy = 0;
        for (let i = 0; i < samples.length; i++)
        {
            const value = samples[i] += 0.045 * resonance(samples[i]);
            peak = Math.max(peak, Math.abs(value));
            energy += value * value;
        }
        const gain = Math.min(0.18 / peak, 0.031 / Math.sqrt(energy / samples.length));
        const room = this.Band(1320, 0.49);
        const taps = [0.017, 0.024, 0.0345, 0.0575, 0.078].map(time => this.Index(time));
        const fadeIn = this.Index(0.001), fadeOut = this.Index(0.018);
        for (let i = 0; i < samples.length; i++)
        {
            const wet = 0.094 * (samples[i - taps[0]] ?? 0) + 0.06 * (samples[i - taps[1]] ?? 0)
                - 0.055 * (samples[i - taps[2]] ?? 0) + 0.052 * (samples[i - taps[3]] ?? 0)
                + 0.04 * (samples[i - taps[4]] ?? 0);
            samples[i] = samples[i] * gain + room(wet);
            if (i < fadeIn) samples[i] *= i / fadeIn;
            if (i > samples.length - fadeOut) samples[i] *= (samples.length - 1 - i) / fadeOut;
        }
    }
}
