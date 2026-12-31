/** What a captain weighs the player can read, from the same place and with the same answer. */
import { expect, test, vi } from 'vitest';
import { fixture } from './fixtures/hunter';
import { warningText } from '../src/game/bridgeWarnings';
import { weaponControls } from '../src/game/contactSelection';
import { eShotWorth } from '../src/game/enums';
import { ShotWorth } from '../src/game/ShotWorth';
import { seekerChance } from '../src/sim/ai/weaponChoice';
import { eCategory, eClosureSource, eDefenceReason, eStandardIdentity, eTrackMode, eTrackStatus } from '../src/sim/sensors/enums';
import type { IDefenceContact } from '../src/sim/sensors/picture/DefencePicture';
import { CmsTuning } from '../src/sim/sensors/units/CmsTuning';
import { commandView, shipView, type ShipView, type TrackView } from '../src/sim/ship/view';
import { eLaunchReason } from '../src/sim/weapons/enums';
import { eKeyLamp } from '../src/ui/enums';
import { EmitterReadout } from '../src/ui/models/EmitterReadout';
import { TubeReadout } from '../src/ui/models/TubeReadout';
import hunter from '../src/sim/ai/hunter.ts?raw';

const round = (range: number, reason = eDefenceReason.Inbound): IDefenceContact => ({
    reference: 91, number: 9, rangeHeld: true, measuredAt: 0, validUntil: 20, centre: { x: range, y: 0 }, range, bearing: 0,
    uncertainty: 10, radial: -4, category: eCategory.Ordnance, identity: eStandardIdentity.Unknown, closure: eClosureSource.Doppler, reason,
});

test('a round without a warning tone alarms the captain and the bridge at the same range', () =>
{
    const { ship } = fixture();
    const defence = vi.spyOn(ship.Cms, 'Defence', 'get');
    for (const [plots, alarm] of [
        [[round(CmsTuning.InboundAlert_km + 1)], false], [[round(800, eDefenceReason.NoClosure)], false], [[round(1_200), round(800)], true],
    ] as const)
    {
        defence.mockReturnValue(plots);
        const captain = commandView(ship, ship.PublishPicture(0)), bridge = shipView(ship, null, 0);
        expect(captain.inbound).toEqual(bridge.inbound);
        expect(bridge.inbound?.range).toBe(alarm ? 800 : undefined);
        expect(warningText(bridge)).toBe(alarm ? 'TORPEDO INBOUND' : '');
    }
});

test('TORPEDO INBOUND stands above a LOCK and below a LAUNCH and a seeker', () =>
{
    const { ship } = fixture();
    const view = { ...shipView(ship, null, 0), inbound: round(800) };
    const heard = (more: Partial<ShipView['rwr']>) => warningText({ ...view, rwr: { ...view.rwr, ...more } });
    expect(heard({ lock: true })).toBe('TORPEDO INBOUND');
    expect(heard({ launch: true })).toBe('LAUNCH / ILLUMINATED');
    expect(heard({ seeker: true })).toBe('TORPEDO LOCK');
});

const target = {
    number: 4, reference: 204, status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, pos: { x: 3_000, y: 0 }, vel: { x: 0, y: 0 },
    radial: 0, bearing: 0, origin: { x: 0, y: 0 }, sources: [], errAlong: 5, errCross: 5, uncertainty: 7, age: 0, mature: true, fireControlEligible: true,
} as unknown as TrackView;

test('NO ACQ comes with a full run of empty looks, NO LCK stays for a lock still being built', () =>
{
    const { ship } = fixture();
    const base = shipView(ship, null, 0);
    const words = (failed: boolean) =>
    {
        const view: ShipView = { ...base, tracks: [target], lock: 4, radar: { ...base.radar, fireControlOn: true, fireControlReady: false, acquisitionFailed: failed } };
        const controls = weaponControls(view, { kind: 'track', number: 4, reference: 204 });
        const tube = controls.channelReasons.indexOf(eLaunchReason.NoSolution);
        expect(tube).toBeGreaterThanOrEqual(0);
        return TubeReadout.Read(view, controls, tube).Status;
    };
    expect(words(false)).toBe('NO LCK');
    expect(words(true)).toBe('NO ACQ');
});

test('the RADAR key is lit, dark or red like its neighbours, also when fire control holds no target', () =>
{
    const { ship } = fixture();
    const base = shipView(ship, null, 0);
    const key = (more: Partial<ShipView['radar']>, cmsAvailable = true) =>
        EmitterReadout.Radar({ ...base, cmsAvailable, tracks: [target], lock: 4, radar: { ...base.radar, on: false, fireControlOn: false, ...more } });
    expect(key({})).toEqual({ Enabled: true, Lit: false, Lamp: null, State: 'OFF' });
    for (const on of [{ on: true }, { fireControlOn: true }, { on: true, fireControlOn: true, acquisitionFailed: true }])
        expect(key(on)).toEqual({ Enabled: true, Lit: true, Lamp: null, State: 'ON' });
    expect(key({ available: false, fireControlAvailable: false })).toEqual({ Enabled: false, Lit: false, Lamp: eKeyLamp.Fail, State: 'OFFLINE' });
    expect(key({ on: true }, false).Lamp).toBe(eKeyLamp.Fail);
});

test('the word for a shot comes from the number the captain weighs, the best of the tubes that can fire', () =>
{
    const { ship } = fixture();
    const loads = shipView(ship, null, 0).weapons.tubeLoads;
    const shares = loads.map(load => load ? seekerChance(load, target, ship) : 0);
    expect(ShotWorth.Read(ship, target, loads, loads.map(() => true))).toBe(ShotWorth.Word(Math.max(...shares)));
    expect(ShotWorth.Read(ship, target, loads, loads.map(() => false))).toBeNull();
    expect(ShotWorth.Read(ship, undefined, loads, loads.map(() => true))).toBeNull();
    expect([1, 0.7, 0.5, 0.2, 0].map(share => ShotWorth.Word(share))).toEqual([eShotWorth.Good, eShotWorth.Good, eShotWorth.Fair, eShotWorth.Poor, eShotWorth.Poor]);
});

/**
 * Everything that a captain reads past the published view. All of it is his own ship, and the player finds it at the
 * place named here. A new entry needs such a place first.
 */
const OWN_SHIP: Readonly<Record<string, string>> = {
    'Bay': 'WEAPONS, ENG', 'Bay.Total': 'WEAPONS', 'Bay.Tubes': 'WEAPONS', 'Cmee': 'CHAFF', 'Hull': 'ENG', 'OwnRounds': 'CONTACTS, TARGET',
    'Pds.Firing': 'lamp PDS', 'PublishPicture': 'the published view itself', 'Wcs': 'WEAPONS', 'Wcs.LastLaunch': 'LOG', 'beacon.On': 'SOS',
    'blueprint.tubeSize': 'ENG', 'blueprint.tubes': 'WEAPONS', 'ew.jammer': 'JAM', 'helm.flight.pilot.arrived': 'ORDER', 'helm.orderKind': 'ORDER',
    'helm.s.heading': 'scope', 'helm.s.pos': 'chart', 'helm.s.propellant': 'ENG', 'id': 'own ship', 'sensors.radar': 'EW/ECM', 'transponder.On': 'XPDR',
    'units.avionics.radar.SupportsMti': 'MTI', 'units.flight': 'ENG',
};

test('a captain reads nothing that the player cannot find on the bridge', () =>
{
    const code = hunter.split(/\r?\n/).filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    const read = new Set([...code.matchAll(/\bship\.([A-Za-z_]+(?:\.[A-Za-z_]+)*)/g)].map(match => match[1]));
    expect([...read].filter(name => !(name in OWN_SHIP))).toEqual([]);
    expect(code).not.toMatch(/\bencounter\b/);
});
