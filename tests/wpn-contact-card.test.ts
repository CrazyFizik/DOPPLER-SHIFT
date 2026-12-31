import { expect, test } from 'vitest';

import { wpnContactDetails } from '../src/ui/wpnContactCard';
import { navContactDetails } from '../src/ui/navContactCard';
import { ContactRows } from '../src/ui/models/ContactRows';
import { eBridgeStation } from '../src/ui/enums';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { trackRelation } from '../src/sim/ship/registry';
import { eShipType, eShipRank, eShipTypeCode, eSide } from '../src/sim/ship/enums';
import { eStandardIdentity, eCategory, eFireControlMode, eSearchStage, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';

const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
const view = shipView(ship);
// Closing head-on from the north-east: a closest point of approach ahead.
const track: TrackView = {
  number: 12, status: eTrackStatus.Confirmed, pos: { x: 300, y: 400 }, vel: { x: -1, y: -1.2 },
  radial: -0.12, radialSigma: 0.002, velocitySigma: 0.002, sources: [eTrackSource.Radar, eTrackSource.Infrared],
  errAlong: 12.4, errCross: 0.1, errAxis: Math.atan2(400, 300), bearing: 0,
  origin: { x: 0, y: 0 }, age: 3, uncertainty: 12.4, mature: true, mode: eTrackMode.Tracking,
};
const selected = { kind: 'track', number: 12 } as const;
const iff = { side: eSide.Red, prefix: eShipTypeCode.FF, pennant: 'F72', name: 'Vigilant', shipType: eShipType.Frigate, rank: eShipRank.III } as const;
const card = (entry: TrackView) => wpnContactDetails({ ...view, tracks: [entry] }, selected)!;
const values = (entry: TrackView) => Object.fromEntries(card(entry).fields.map((field) => [field.label, field.value]));

test('WPN adds the firing solution to the NAV box: error and closest approach, one fact per row', () => {
  expect(card({ ...track, iff }).id).toBe('◇ T12');
  expect(card({ ...track, iff }).fields.map((field) => field.label))
    .toEqual(['NAME', 'TYP', 'CLS', 'IFF', 'BRG', 'RNG', 'ERR', 'TQ', 'RV', 'CRS', 'SPD', 'CPA', 'TCPA', 'LCD', 'CHN']);
  expect(values({ ...track, iff })).toMatchObject({
    NAME: 'F72 VIGILANT', TYP: 'FRIGATE III', CLS: '—', BRG: '037°', RNG: '500 KM', ERR: '±25 KM', RV: '−0.12 KM/S', LCD: 'TRK',
  });
  // An opening contact has no closest approach ahead.
  expect(values({ ...track, vel: { x: 1, y: 1 } })).toMatchObject({ CPA: '—', TCPA: '—' });
});

test('tracking quality alone cannot reveal a velocity vector or a closest approach', () => {
  const slow = { ...track, quality: 0.91, vel: { x: -0.2, y: -0.1 }, velocitySigma: 0.4 };
  expect(values(slow)).toMatchObject({ LCD: 'TRK', SPD: '—', CRS: '—', CPA: '—', TCPA: '—' });
  expect(values({ ...slow, velocitySigma: undefined })).toMatchObject({ CPA: '—', TCPA: '—' });
  const stationary = { ...slow, vel: { x: 0, y: 0 } };
  const moving = { ...view, own: { ...view.own, vel: { x: 0.6, y: 0.8 } }, tracks: [stationary] };
  const fields = wpnContactDetails(moving, selected)!.fields;
  expect(Object.fromEntries(fields.map(f => [f.label, f.value]))).toMatchObject({ SPD: '—', CRS: '—', CPA: '0 KM' });
});

test('WPN values are upper case with separate TYP and CLS fields, and no closing/opening words', () => {
  const ladder = { ...track, category: eCategory.Vessel, classGuess: 'Corvette', classSure: false, rankGuess: eShipRank.III, rankSure: true,
    designGuess: 'Burevestnik-class corvette', designSure: true,
    identity: eStandardIdentity.AssumedFriend };
  expect(values(ladder)).toMatchObject({ NAME: '—', TYP: 'CORVETTE? III', CLS: 'BUREVESTNIK-CLASS', IFF: 'FRIENDLY?' });
  expect(values({ ...track, iff: null })).toMatchObject({ NAME: 'NO REPLY', IFF: 'UNKNOWN' });
  for (const field of card(ladder).fields) {
    expect(field.value).toBe(field.value.toUpperCase());
    expect(field.value).not.toMatch(/CLOSING|OPENING/);
  }
});

test('the WPN and NAV cards are separate: WPN detail never leaks into the NAV box', () => {
  const nav = navContactDetails({ ...view, tracks: [{ ...track, iff }] }, selected)!.fields.map((field) => field.label);
  expect(nav).not.toContain('ERR');
  expect(nav).not.toContain('CPA');
});

test('the WPN contact list has five columns: number, bearing, range, radial velocity and identity', () => {
  const [row] = ContactRows.Read({ ...view, tracks: [{ ...track, iff }] }, eBridgeStation.Weapon);
  expect(row.cells).toEqual(['T12 ', '037°', '500', '−0.12', '◇F72']);
});

test('affiliation can precede a class, an attributed action is independent and a mixed group stays unknown', () => {
  const base = { ...track, category: eCategory.Vessel, identity: eStandardIdentity.Unknown };
  for (const [observed, label] of [
    [base, 'UNKNOWN'],
    [{ ...base, category: eCategory.Rock }, 'UNKNOWN'],
    [{ ...base, unresolvedBearing: true }, 'UNKNOWN'],
    [{ ...base, identity: eStandardIdentity.Neutral }, 'NEUTRAL'],
    [{ ...base, idSide: eSide.Neutral, sideSure: false }, 'UNKNOWN'],
    [{ ...base, identity: eStandardIdentity.AssumedFriend }, 'FRIENDLY?'],
    [{ ...base, identity: eStandardIdentity.Friend }, 'FRIENDLY'],
    [{ ...base, identity: eStandardIdentity.Suspect, idSide: eSide.Red }, 'ENEMY?'],
    [{ ...base, identity: eStandardIdentity.Hostile, idSide: eSide.Red }, 'ENEMY'],
    [{ ...base, identity: eStandardIdentity.Hostile }, 'ENEMY'],
    [{ ...base, category: eCategory.Ordnance }, 'UNKNOWN'],
  ] as const) for (const hostileAction of [false, true]) {
    const hostile = hostileAction && label !== 'FRIENDLY' && label !== 'ENEMY';
    const relation = hostile || label === 'ENEMY' ? eStandardIdentity.Hostile : label === 'FRIENDLY'
      ? eStandardIdentity.Friend : label === 'NEUTRAL' ? eStandardIdentity.Neutral : eStandardIdentity.Unknown;
    const entry: TrackView = { ...observed, hostileAction };
    expect(trackRelation(view.identity.side, entry)).toBe(relation);
    const mark = hostile ? '◇' : label.startsWith('FRIENDLY') ? '○' : label.startsWith('NEUTRAL') ? '△'
      : label.startsWith('ENEMY') ? '◇' : '□';
    const nav = navContactDetails({ ...view, tracks: [entry] }, selected)!;
    const id = mark + ' T12';
    expect(card(entry).id).toBe(id);
    expect(nav.id).toBe(id);
    const row = ContactRows.Read({ ...view, tracks: [entry] }, eBridgeStation.Navigation)[0];
    expect(row.color).toBe(card(entry).color);
    expect(row.cells[1].match(/^[○△◇]/)?.[0] ?? '□').toBe(mark);
    expect(row.cells[0]).toBe(hostileAction ? 'T12!' : 'T12 ');
    expect(ContactRows.Read({ ...view, tracks: [entry] }, eBridgeStation.Weapon)[0].cells[0]).toBe(row.cells[0]);
    const indication = hostile ? 'HOSTILE' : label;
    expect(values(entry).IFF).toBe(indication);
    const restored = { ...entry, hostileAction: false };
    expect(row.color).toBe(card(hostile ? { ...restored, identity: eStandardIdentity.Hostile } : restored).color);
    expect(values(restored).IFF).toBe(label);
    const description = indication + ' contact T12';
    expect(card(entry).description).toBe(description);
    expect(nav.description).toBe(description);
    expect(row.identification).toContain('/ ' + indication);
    expect(nav.fields.find(f => f.label === 'IFF')!.value).toBe(indication);
  }
});

test('identifying a decoy retires the ship label, including an unanswered previous interrogation', () => {
  const decoy = { ...track, iff: null, lastIff: iff, inert: true, category: eCategory.Decoy, categorySure: true,
    identity: eStandardIdentity.Unknown };
  expect(values(decoy)).toMatchObject({ NAME: '—', TYP: 'DECOY', CLS: '—', IFF: '—' });
  const scene = { ...view, tracks: [decoy] };
  const nav = navContactDetails(scene, selected)!;
  expect(nav.fields.slice(0, 4).map(f => f.value)).toEqual(['—', 'DECOY', '—', '—']);
  expect(ContactRows.Read(scene, eBridgeStation.Navigation)[0].cells[1]).toBe('DECOY');
  expect(ContactRows.Read(scene, eBridgeStation.Weapon)[0].identification).not.toContain('F72');
});

test('CHN distinguishes the search stage from FCR without adding controls or lamps', () => {
  for (const details of [navContactDetails, wpnContactDetails]) {
    const tracked = { ...track, searchStage: eSearchStage.TrackWhileScan };
    const scene = { ...view, tracks: [tracked], lock: track.number, radar: { ...view.radar, on: true,
      fireControlOn: true, fireControlMode: eFireControlMode.Track } };
    const channel = (v: typeof view) => details(v, selected)!.fields.find(f => f.label === 'CHN')!;
    expect(channel(scene).title).toContain('NSR TWS');
    expect(channel(scene).title).toContain('FCR TRACK');
    expect(channel(scene).lamps).toHaveLength(4);
    expect(channel({ ...scene, lock: null }).title).not.toContain('FCR');
    const beam = channel({ ...scene, tracks: [track], radar: { ...scene.radar, on: false, fireControlMode: eFireControlMode.Illuminate } });
    expect(beam.title).not.toContain('NSR');
    expect(beam.title).toContain('FCR ILLUM');
  }
});

test('both cards and the list bind to a contact lifetime', () => {
  const frame = { ...view, tracks: [{ ...track, reference: 74 }] };
  const old = { ...selected, reference: 73 };
  expect(navContactDetails(frame, old)).toBeNull();
  expect(wpnContactDetails(frame, old)).toBeNull();
  expect(ContactRows.Read(frame)[0].selection.reference).toBe(74);
});

test('report a historical acceleration lower bound on the existing speed line', () => {
  const entry = { ...track, acceleration: .007298, accelerationSpan: 61, accelerationAge: 702 };
  const speed = (fields: { label: string; title?: string }[]) => fields.find(x => x.label === 'SPD')!;
  const detail = 'Observed ≥7.2 m/s² over 01:01 / 11:42 ago';
  expect(speed(card(entry).fields).title).toBe(detail);
  expect(speed(navContactDetails({ ...view, tracks: [entry] }, selected)!.fields).title).toBe(detail);
  expect(speed(card({ ...track, acceleration: .007 }).fields).title).toBeUndefined();
});

test('WPN shows an angular error for a bearing and preserves quality below unity', () => {
  const bearing = { ...track, mode: eTrackMode.Bearing, pos: null, errCross: Math.PI / 60, mature: false };
  expect(values(bearing)).toMatchObject({ RNG: '—', ERR: '±6.0°' });
  expect(values({ ...track, quality: 0 }).TQ).toBe('0.00');
  expect(values({ ...track, quality: .00001 }).TQ).toBe('<0.01');
  expect(values({ ...track, quality: .01 }).TQ).toBe('0.01');
  expect(values({ ...track, quality: .9985 }).TQ).toBe('>0.99');
  expect(values({ ...track, quality: 1 }).TQ).toBe('1.00');
  expect(values({ ...bearing, mode: eTrackMode.Lost, status: eTrackStatus.Lost }).ERR).toBe('—');
});
