import { expect, test } from 'vitest';

import { wpnContactDetails } from '../src/ui/wpnContactCard';
import { navContactDetails } from '../src/ui/navContactCard';
import { contactRows } from '../src/ui/hud';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { trackRelation } from '../src/sim/ship/registry';
import { eRelation, eShipType, eShipRank, eShipTypeCode, eStandardIdentity, eSide } from '../src/sim/ship/enums';
import { eCategory, eFireControlMode, eSearchStage, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';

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
    .toEqual(['NAME', 'CLS', 'IFF', 'BRG', 'RNG', 'ERR', 'RV', 'CRS', 'SPD', 'CPA', 'TCPA', 'LCD', 'CHN']);
  expect(values({ ...track, iff })).toMatchObject({
    NAME: 'F72 VIGILANT', CLS: 'FF III', BRG: '037°', RNG: '500 km', ERR: '±12 km', RV: '−0.12 km/s', LCD: 'TRK',
  });
  // An opening contact has no closest approach ahead.
  expect(values({ ...track, vel: { x: 1, y: 1 } })).toMatchObject({ CPA: '—', TCPA: '—' });
});

test('WPN values are upper case and class names are type codes, with no closing/opening words', () => {
  const ladder = { ...track, category: eCategory.Vessel, classGuess: 'Corvette', classSure: false, rankGuess: eShipRank.III, rankSure: true,
    identity: eStandardIdentity.AssumedFriend };
  expect(values(ladder)).toMatchObject({ NAME: '—', CLS: 'FS? III', IFF: 'FRIEND?' });
  expect(values({ ...track, iff: null })).toMatchObject({ NAME: 'NO REPLY', IFF: 'UNKNOWN' });
  for (const field of card(ladder).fields) {
    expect(field.value.replace(/km(\/s)?/g, '')).toBe(field.value.replace(/km(\/s)?/g, '').toUpperCase());
    expect(field.value).not.toMatch(/CLOSING|OPENING/);
  }
});

test('the WPN and NAV cards are separate: WPN detail never leaks into the NAV box', () => {
  const nav = navContactDetails({ ...view, tracks: [{ ...track, iff }] }, selected)!.fields.map((field) => field.label);
  expect(nav).not.toContain('ERR');
  expect(nav).not.toContain('CPA');
});

test('the WPN contact list has five columns: number, bearing, range, radial velocity and identity', () => {
  const [row] = contactRows({ ...view, tracks: [{ ...track, iff }] }, 'weapon');
  expect(row.cells).toEqual(['T12 ', '037°', '500', '−0.12', '◇F72']);
});

test('affiliation can precede a class, an attributed action is independent and a mixed group stays unknown', () => {
  const base = { ...track, category: eCategory.Vessel, identity: eStandardIdentity.Unknown };
  for (const [observed, label] of [
    [base, 'UNKNOWN'],
    [{ ...base, hostileAction: true }, 'HOSTILE'],
    [{ ...base, identity: eStandardIdentity.AssumedFriend, hostileAction: true, idSide: eSide.Blue }, 'HOSTILE'],
    [{ ...base, identity: eStandardIdentity.Suspect, hostileAction: true, idSide: eSide.Red }, 'HOSTILE'],
    [{ ...base, identity: eStandardIdentity.Friend, hostileAction: true }, 'FRIEND'],
    [{ ...base, identity: eStandardIdentity.Neutral, hostileAction: true }, 'NEUTRAL'],
    [{ ...base, category: eCategory.Rock }, 'UNKNOWN'],
    [{ ...base, identity: eStandardIdentity.Hostile, hostileAction: true, idSide: eSide.Red, sideSure: true }, 'ENEMY'],
    [{ ...base, identity: eStandardIdentity.Hostile, hostileAction: true, idSide: eSide.Red, sideSure: false }, 'HOSTILE'],
    [{ ...base, identity: eStandardIdentity.Hostile, hostileAction: true, idSide: eSide.Neutral, sideSure: true }, 'HOSTILE'],
    [{ ...base, unresolvedBearing: true }, 'UNKNOWN'],
    [{ ...base, identity: eStandardIdentity.Neutral }, 'NEUTRAL'],
    [{ ...base, idSide: eSide.Neutral, sideSure: false }, 'NEUTRAL?'],
    [{ ...base, identity: eStandardIdentity.AssumedFriend }, 'FRIEND?'],
    [{ ...base, identity: eStandardIdentity.Friend }, 'FRIEND'],
    [{ ...base, identity: eStandardIdentity.Suspect, idSide: eSide.Red }, 'ENEMY?'],
    [{ ...base, identity: eStandardIdentity.Hostile, idSide: eSide.Red }, 'ENEMY'],
    [{ ...base, identity: eStandardIdentity.Hostile, hostileAction: true }, 'HOSTILE'],
    [{ ...base, identity: eStandardIdentity.Hostile }, 'UNKNOWN'],
  ] as const) {
    const relation = label === 'HOSTILE' || label === 'ENEMY' ? eRelation.Hostile : label === 'FRIEND'
      ? eRelation.Friendly : label === 'NEUTRAL' ? eRelation.Neutral : eRelation.Unknown;
    const entry: TrackView = observed;
    expect(trackRelation(view.identity.side, entry)).toBe(relation);
    // The operator can see a tentative side without upgrading the tactical verdict.
    const mark = label.startsWith('FRIEND') ? '○' : label.startsWith('NEUTRAL') ? '△'
      : label.startsWith('ENEMY') || label === 'HOSTILE' ? '◇' : '□';
    expect(card(observed).id).toBe(mark + ' T12');
    expect(navContactDetails({ ...view, tracks: [observed] }, selected)!.id).toBe(mark + ' T12');
    const row = contactRows({ ...view, tracks: [observed] }, 'navigation')[0];
    expect(row.color).toBe(card(observed).color);
    expect(row.cells[1].match(/^[○△◇]/)?.[0] ?? '□').toBe(mark);
    expect(values(observed).IFF).toBe(label);
    expect(card(observed).description).toBe(label + ' contact T12');
    expect(navContactDetails({ ...view, tracks: [observed] }, selected)!.description).toBe(label + ' contact T12');
    expect(contactRows({ ...view, tracks: [observed] })[0].identification).toContain('/ ' + label);
    expect(navContactDetails({ ...view, tracks: [observed] }, selected)!.fields.find(f => f.label === 'IFF')!.value).toBe(label);
  }
});

test('identifying a decoy retires the ship label, including an unanswered previous interrogation', () => {
  const decoy = { ...track, iff: null, lastIff: iff, inert: true, category: eCategory.Decoy, categorySure: true,
    identity: eStandardIdentity.Unknown };
  expect(values(decoy)).toMatchObject({ NAME: '—', CLS: 'DECOY', IFF: '—' });
  const scene = { ...view, tracks: [decoy] };
  const nav = navContactDetails(scene, selected)!;
  expect(nav.fields.slice(0, 3).map(f => f.value)).toEqual(['—', 'DECOY', '—']);
  expect(contactRows(scene, 'navigation')[0].cells[1]).toBe('DECOY');
  expect(contactRows(scene, 'weapon')[0].identification).not.toContain('F72');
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
