import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { LinkMargin, type ILinkTerms } from '../../../src/sim/sensors/LinkMargin';
import { DetectionChances } from '../../../src/sim/sensors/DetectionChances';
import { eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { SensorSuite } from '../../../src/sim/sensors/catalog/SensorSuite';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at } from '../../fixtures/sensors';
import { frame } from '../contacts/sample-looks';

const terms = (): ILinkTerms => ({ Equipment: 0, Signature: 0, Damage: 0, Interference: 0 });

test('a margin is the product of its terms', () =>
{
    const t = terms();
    const margin = LinkMargin.Esm(20_000, 3, 0.5, 1, t);
    expect(t.Equipment * t.Signature * t.Damage / t.Interference).toBeCloseTo(margin, 12);
    expect(t).toMatchObject({ Signature: 3, Damage: 0.5, Interference: 2 });
    const s = terms();
    const perM2 = LinkMargin.Search(RadarBlueprints.Search.nsr400L, 5000, 60, 0.8, 1.5, s);
    expect(perM2).toBeCloseTo(RadarEquation.SearchSnrPerM2(RadarBlueprints.Search.nsr400L, 5000, 60, 0.8) / 1.5, 12);
    expect(s.Equipment * s.Damage / s.Interference).toBeCloseTo(perM2, 12);
    const i = terms();
    expect(LinkMargin.Infrared(0.4, 50_000, 0.9, i)).toBeCloseTo(i.Equipment * i.Signature * i.Damage, 15);
});

test('a shared dwell and the two passive paths expose the same factors as the installed equations', () =>
{
    const t = terms();
    const set = { ...RadarBlueprints.FireControl.fcr200Ku, band_GHz: RadarBlueprints.FireControl.fcr200Ku.emission.band_GHz };
    const direct = SensorSuite.Models.pcl77.directReceiver!;
    const light = { power_W: 1000, solidAngle_sr: 1, frame_s: 60, band_GHz: 9 };
    expect(LinkMargin.Track(set, 2_000, .8, 2, 3, 4, t)).toBeCloseTo(RadarEquation.TrackSnrPerM2(set, 2_000, .8) / 48, 10);
    expect(t).toMatchObject({ Signature: 1, Damage: .8, Interference: 48 });
    expect(LinkMargin.Direct(1_000, 2, direct, .5, t)).toBeCloseTo(RadarEquation.RfReceiverMargin(1_000, 2, direct) * .5, 10);
    expect(t).toMatchObject({ Signature: 2, Damage: .5, Interference: 1 });
    expect(LinkMargin.Direct(direct.maxRange_km + 1, 2, direct, .5, t)).toBe(0);
    expect(t.Equipment).toBe(0);
    expect(LinkMargin.Bistatic(light, 20, 50, .5, 0, t)).toBeCloseTo(RadarEquation.BistaticSnrPerM2(light, 20, 50, .5), 10);
    expect(t).toMatchObject({ Signature: 1, Damage: .5, Interference: 1 });
    // Jamming in the passive receiver's beam divides the echo as it does a radar's.
    expect(LinkMargin.Bistatic(light, 20, 50, .5, 3, t)).toBeCloseTo(RadarEquation.BistaticSnrPerM2(light, 20, 50, .5) / 4, 10);
    expect(t.Interference).toBe(4);
});

test('passive radar adds up every frame of its integration time, and waits for one slower frame', () =>
{
    const { integration_s } = SensorTuning.passive;
    const light = (frame_s: number) => ({ power_W: 1000, solidAngle_sr: 1, frame_s, band_GHz: 9 });
    const once = RadarEquation.BistaticSnrPerM2(light(integration_s), 20, 50);
    // An illuminator's average power fixes the energy received in a look, however fast it scans.
    for (const scans of [2, 8])
    {
        expect(RadarEquation.PassiveLook_s(light(integration_s / scans))).toBe(integration_s);
        expect(RadarEquation.BistaticSnrPerM2(light(integration_s / scans), 20, 50)).toBeCloseTo(once, 10);
    }
    expect(RadarEquation.PassiveLook_s(light(integration_s * 2))).toBe(integration_s * 2);
    expect(RadarEquation.BistaticSnrPerM2(light(integration_s * 2), 20, 50) / once).toBeCloseTo(2, 10);
});

test('an impossible path returns zero and replaces any earlier explanation', () =>
{
    const t = terms();
    LinkMargin.Esm(500, 3, 1, 4, t);
    expect(LinkMargin.Esm(SensorTuning.esm.maxRange_km + 1, 2, .5, 0, t)).toBe(0);
    expect(t).toEqual({ Equipment: 0, Signature: 2, Damage: .5, Interference: 1 });
    const light = { power_W: 1000, solidAngle_sr: 1, frame_s: 60, band_GHz: 9 };
    const set = { ...RadarBlueprints.FireControl.fcr200Ku, band_GHz: RadarBlueprints.FireControl.fcr200Ku.emission.band_GHz };
    for (const range of [0, -1])
    {
        expect(LinkMargin.Search(RadarBlueprints.Search.nsr400L, range, 60, 1, 1)).toBe(0);
        expect(LinkMargin.Track(set, range, 1, 0, 0, 1)).toBe(0);
        expect(LinkMargin.Bistatic(light, range, 1, 1)).toBe(0);
        expect(LinkMargin.Bistatic(light, 1, range, 1)).toBe(0);
        expect(LinkMargin.Infrared(1, range, .5)).toBe(0);
        expect(LinkMargin.Esm(range, 1, 1)).toBe(0);
    }
});

test('steady intercepts follow the 14 dB threshold curve on both sides of the nominal reach', () =>
{
    expect(LinkMargin.Heard(0)).toBe(0);
    // Reference erfc values, independent of the game's normal-CDF approximation.
    for (const [margin, probability] of [[.5, .02400974], [10 ** -.1, .24442568], [1, .52798100], [10 ** .1, .82315990], [2, .99858509]])
    {
        expect(LinkMargin.Heard(margin)).toBeCloseTo(probability, 6);
        expect(DetectionChances.Of(eTrackSource.Esm, margin)).toBeCloseTo(probability, 6);
    }
});

const radar = (id: number, x: number, carrier_GHz: number) => at(id, x, 0, {
    transmissions: [{ kind: eEmitterKind.Radar, power: RadarEquation.SearchEsmPower(REFERENCE_RADAR), params: { carrier_GHz, prf_kHz: 1.2, pulse_us: 20 } }],
});
const buoy = (id: number, x: number) => at(id, x, 0, {
    transmissions: [{ kind: eEmitterKind.Jammer, power: RadarEquation.JammerEsmPower(SensorTuning.buoyJammer, 9.5), bandwidth_MHz: SensorTuning.buoyJammer.bandwidth_MHz,
        params: { carrier_GHz: 9.5, prf_kHz: 0, pulse_us: 0 } }],
});

test('distance filtering keeps the inclusive edge and its misses, and draws nothing for a source out of reach', () =>
{
    const own = at(1, 0, 0);
    const edge = SensorTuning.esm.maxRange_km;
    const far = radar(2, edge + 1, 9.5);
    const sample = far.transmissions![0];
    const many = { ...far, transmissions: [sample, { ...sample, receiverId: 3 }, { ...sample, receiverId: 1 }] };
    const nearby = radar(3, 1_000, 9.5);
    const withDistance = createRng(7);
    const isolated = createRng(7);
    const log = frame(10);
    const actual = EsmReceiver.Receive(own, [many, nearby], 1, withDistance, log);
    expect(actual).toEqual(EsmReceiver.Receive(own, [nearby], 1, isolated));
    expect(actual).toHaveLength(1);
    expect(withDistance()).toBe(isolated());
    expect(log.Looks.slice(0, 2).map(l => [l.Source, l.Snr, l.Detected])).toEqual([[2, 0, false], [2, 0, false]]);
    for (const distance of [edge - 1, edge, edge + 1])
    {
        const visit = frame(10);
        EsmReceiver.Receive(own, [radar(2, distance, 9.5)], 1, createRng(5), visit);
        expect(visit.Looks[0].Snr > 0).toBe(distance <= edge);
    }
});

test('a noise jammer deafens the ESM channels inside its band and only those', () =>
{
    const own = at(1, 0, 0);
    const heard = (others: ReturnType<typeof at>[], id: number) => EsmReceiver.Receive(own, others, 1, createRng(3)).filter(plot => plot.objectId === id).length;
    // A radar on the jammer's carrier and one outside its 100 MHz, both well inside ESM reach.
    const inBand = radar(2, 20_000, 9.5);
    const outOfBand = radar(3, 20_000, 9.4);
    expect(heard([inBand], 2)).toBe(1);
    // A buoy 50 km off raises the in-band noise far above the radar's margin.
    const jam = LinkMargin.EsmJamToNoise(50, RadarEquation.JammerEsmPower(SensorTuning.buoyJammer, 9.5), SensorTuning.buoyJammer.bandwidth_MHz, 1);
    // 30 kW over 100 MHz, received at 50 km in a 1 MHz channel over the −104 dBm noise floor.
    expect(jam).toBeCloseTo(19.008844, 6);
    expect(heard([inBand, buoy(4, 50)], 2)).toBe(0);
    expect(heard([outOfBand, buoy(4, 50)], 3)).toBe(1);
    // The jammer's own noise is what ESM hears of it: it does not hide itself.
    expect(heard([buoy(4, 50)], 4)).toBe(1);
    // Far away its noise is below the channel's own.
    expect(LinkMargin.EsmJamToNoise(20_000, RadarEquation.JammerEsmPower(SensorTuning.buoyJammer, 9.5), SensorTuning.buoyJammer.bandwidth_MHz, 1)).toBeLessThan(0.01);
});

test('our own noise jammer deafens our ESM across its band, through the antennas\' isolation', () =>
{
    const jamming = (id: number) => at(id, 0, 0, {
        transmissions: [{ kind: eEmitterKind.Jammer, power: RadarEquation.JammerEsmPower(SensorTuning.buoyJammer, 9.5), bandwidth_MHz: SensorTuning.buoyJammer.bandwidth_MHz,
            params: { carrier_GHz: 9.5, prf_kHz: 0, pulse_us: 0 } }],
    });
    const heard = (own: ReturnType<typeof at>, others: ReturnType<typeof at>[], id: number) =>
        EsmReceiver.Receive(own, others, 1, createRng(3)).filter(plot => plot.objectId === id).length;
    // A radar close by, its line far above the threshold.
    const inBand = radar(2, 500, 9.5);
    const outOfBand = radar(3, 500, 9.4);
    expect(heard(at(1, 0, 0), [inBand], 2)).toBe(1);
    expect(heard(jamming(1), [inBand], 2)).toBe(0);
    expect(heard(jamming(1), [outOfBand], 3)).toBe(1);
    // 80 dB of isolation leaves the jammer's in-band noise some 79 dB over the channel's own.
    const self = LinkMargin.EsmSelfJamToNoise(RadarEquation.JammerEsmPower(SensorTuning.buoyJammer, 9.5), SensorTuning.buoyJammer.bandwidth_MHz, 9.5, 1);
    expect(10 * Math.log10(self)).toBeGreaterThan(75);
    expect(10 * Math.log10(self)).toBeLessThan(85);
});

test('wideband noise radiometer scales by channel share (B_ch / B_j) * sqrt(B_j * tau) and reactive ship jammers screen real radar bands', () =>
{
    const corvetteJammer = { power_kW: 0.5, gain_dBi: 20, bandwidth_MHz: 100 };
    const narrow = RadarEquation.EsmPowerOfEirp(RadarEquation.Eirp_W(0.5, 20), 9.5, 0);
    const wideband = RadarEquation.JammerEsmPower(corvetteJammer, 9.5);
    // 100 MHz / 1 MHz channel share (0.01) times sqrt(1e8 * 1) radiometer gain (10,000) = 100x narrowband margin.
    expect(wideband / narrow).toBeCloseTo(100, 9);
    const reach = RadarEquation.EsmReach_km(wideband);
    expect(reach).toBeGreaterThan(4_000);
    expect(reach).toBeLessThan(8_000);

    const own = at(1, 0, 0);
    const lBand = radar(2, 20_000, 1.3);
    const xBand = radar(3, 20_000, 9.4);
    const reactive = at(4, 50, 0, {
        transmissions: [{
            kind: eEmitterKind.Jammer,
            power: RadarEquation.JammerEsmPower(corvetteJammer, 9.5),
            bandwidth_MHz: corvetteJammer.bandwidth_MHz,
            reactive: true,
            params: { carrier_GHz: 9.5, prf_kHz: 0, pulse_us: 0 },
        }],
    });
    expect(EsmReceiver.Receive(own, [lBand, xBand], 1, createRng(3)).map(p => p.objectId).sort()).toEqual([2, 3]);
    expect(EsmReceiver.Receive(own, [lBand, xBand, reactive], 1, createRng(3)).map(p => p.objectId)).toEqual([4]);
});
