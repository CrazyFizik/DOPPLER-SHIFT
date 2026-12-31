import { Palette } from '../src/game/Palette';
import { SHIPS } from '../src/sim/blueprints';
import { createEncounter } from '../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { trackRelation } from '../src/sim/ship/registry';
import { expect, test } from 'vitest';
import { ContactSymbol } from '../src/game/ContactSymbol';
import { ContactAffiliation } from '../src/sim/sensors/picture/ContactAffiliation';
import { eStandardIdentity } from '../src/sim/sensors/enums';
import { eSide } from '../src/sim/ship/enums';

const ladder = [
  [eStandardIdentity.Friend, eStandardIdentity.Friend, 'FRIENDLY'],
  [eStandardIdentity.AssumedFriend, eStandardIdentity.Unknown, 'HOSTILE'],
  [eStandardIdentity.Neutral, eStandardIdentity.Neutral, 'HOSTILE'],
  [eStandardIdentity.Unknown, eStandardIdentity.Unknown, 'HOSTILE'],
  [eStandardIdentity.Suspect, eStandardIdentity.Unknown, 'HOSTILE'],
  [eStandardIdentity.Hostile, eStandardIdentity.Hostile, 'ENEMY'],
] as const;

test('the standard has six displayed operator assessments and one internal pending state', () => {
  expect(Object.values(eStandardIdentity)).toEqual(['PENDING', 'UNKNOWN', 'ASSUMED FRIEND', 'FRIEND', 'NEUTRAL', 'SUSPECT', 'HOSTILE']);
  expect(new ContactSymbol({ identity: eStandardIdentity.Pending }, eSide.Blue).Iff).toBe('UNKNOWN');
  expect(new ContactAffiliation({}, eSide.Blue).Tactical).toBe(eStandardIdentity.Unknown);
  const symbols = ladder.map(([identity]) => new ContactSymbol({ identity }, eSide.Blue));
  expect(symbols.map(symbol => symbol.Iff)).toEqual(['FRIENDLY', 'FRIENDLY?', 'NEUTRAL', 'UNKNOWN', 'ENEMY?', 'ENEMY']);
  expect(symbols.map(symbol => symbol.Color)).toEqual([Palette.Blue, Palette.Blue, Palette.White, Palette.Grey, Palette.Red, Palette.Red]);
});

test.each(ladder)('ICW can override the tactical relation of %s without becoming an operator report', (identity, normal, iff) => {
  const track = Object.freeze({ identity });
  const during = Object.freeze({ ...track, hostileAction: true });
  const side = eSide.Blue;
  const reading = new ContactAffiliation(track, side);
  const alarm = new ContactAffiliation(during, side);
  expect(reading.Tactical).toBe(identity);
  expect(trackRelation(side, track)).toBe(normal);
  expect(trackRelation(side, during)).toBe(identity === eStandardIdentity.Friend ? eStandardIdentity.Friend : eStandardIdentity.Hostile);
  expect(alarm.Operator).toBe(identity);
  expect(alarm.Verdict).toBe(reading.Verdict);
  const symbol = new ContactSymbol(during, side);
  expect(symbol.Iff).toBe(iff);
  expect(symbol.Color).toBe(identity === eStandardIdentity.Friend ? Palette.Blue : Palette.Red);
  const after = { ...during, hostileAction: false };
  expect(new ContactAffiliation(after, side)).toEqual(reading);
  expect(new ContactSymbol(after, side).Iff).toBe(new ContactSymbol(track, side).Iff);
});

test('authentication during an attack takes immediate precedence and persists when it ends', () => {
  const side = eSide.Blue;
  const track = { identity: ContactAffiliation.Declared(side, side, false), hostileAction: true };
  expect(track.identity).toBe(eStandardIdentity.AssumedFriend);
  expect(new ContactSymbol(track, side).Iff).toBe('HOSTILE');
  track.identity = ContactAffiliation.Declared(side, side, true);
  expect(new ContactSymbol(track, side).Iff).toBe('FRIENDLY');
  expect(trackRelation(side, track)).toBe(eStandardIdentity.Friend);
  track.hostileAction = false;
  expect(new ContactSymbol(track, side).Iff).toBe('FRIENDLY');
});

// Hold the blueprint fixed while changing the operator. The exercise is independent of fleet assignments.
const publicDesigns = ['swift', 'pike', 'ravenIIB', 'trader', 'bogatyr'] as const;
const restricted = [['burevestnik', eSide.Blue], ['sentinel', eSide.Red], ['herald', eSide.Red]] as const;
const fleet = [
  ...publicDesigns.flatMap(key => [eSide.Neutral, eSide.Red].map(side => [key, side] as const)),
  ...restricted,
] as const;
const friendly = [...publicDesigns.map(key => [key, eSide.Blue] as const), ...restricted] as const;

test('the identification matrix covers the entire active fleet', () => {
  expect(friendly.map(([key]) => key).sort()).toEqual(Object.keys(SHIPS).sort());
});

function contactScene(key: keyof typeof SHIPS, operator: eSide, observerSide: eSide, indexed: boolean, open: boolean) {
  const observer = createSpaceShip(1, { side: observerSide, hullNumber: 11 }, new PlayerHelm());
  const ship = createSpaceShip(2, { side: operator, hullNumber: 31, blueprint: SHIPS[key], name: 'Juniper' }, new PlayerHelm());
  const battle = createEncounter(19, [observer, ship]);
  if (!indexed) battle.IndexHulls([]);
  for (const body of battle.ships) {
    body.ApplyOrder({ kind: 'coast' });
    body.helm.s.pos = { x: body === ship ? 1200 : 0, y: 0 };
    body.helm.s.vel = { x: 0, y: 0 };
    body.ApplyOrder({ kind: 'radar', on: body === observer });
    body.ApplyOrder({ kind: 'radarRange', km: 2000 });
    body.ApplyOrder({ kind: 'mti', on: false });
    body.transponder.Switch(body === ship && open);
  }
  return { observer, ship, battle };
}

test.each(fleet)('%s with a %s operator distinguishes the yard, a matching hull file and a live reply', (key, operator) => {
  const observerSide = operator === eSide.Blue ? eSide.Red : eSide.Blue;
  const publicDesign = publicDesigns.some(design => design === key);
  const declared = operator === eSide.Neutral ? 'NEUTRAL' : 'ENEMY';
  function reception(indexed: boolean, open: boolean) {
    const { observer, ship, battle } = contactScene(key, operator, observerSide, indexed, open);
    let design = false, confirmed = false, reply = false, enemy = false;
    for (let i = 0; i < 90; i++) {
      battle.Step(1);
      const record = observer.sensors.contacts.RecordByKey(ship.id);
      if (!record?.number) continue;
      design ||= !!record.designSure;
      reply ||= !!record.iff || !!record.claim;
      const identified = !!record.hullSure || reply;
      const symbol = new ContactSymbol(record, observerSide);
      const iff = symbol.Iff;
      expect(trackRelation(observerSide, record)).toBe(iff === 'ENEMY?' ? eStandardIdentity.Unknown : symbol.Affiliation);
      if (publicDesign) {
        // A tentative hull file can suggest an enemy. Neutrality always needs confirmation.
        if (!identified && record.hull) {
          expect(indexed).toBe(true);
          expect(record.hull.side).toBe(operator);
        }
        const tentative = record.hull && operator !== eSide.Neutral ? 'ENEMY?' : 'UNKNOWN';
        expect(iff).toBe(identified ? declared : tentative);
      } else {
        if (iff === 'ENEMY?' || iff === 'ENEMY') expect(record.designGuess || identified).toBeTruthy();
        if (identified) expect(iff).toBe('ENEMY');
        if (iff === 'ENEMY') expect(record.designSure || identified).toBeTruthy();
      }
      enemy ||= iff === 'ENEMY';
      confirmed ||= identified;
    }
    return { design, enemy, confirmed, reply };
  }
  expect(reception(false, false)).toEqual({ design: true, enemy: !publicDesign, confirmed: false, reply: false });
  expect(reception(true, false)).toEqual({ design: true, enemy: operator !== eSide.Neutral, confirmed: true, reply: false });
  expect(reception(false, true)).toMatchObject({ enemy: operator !== eSide.Neutral, confirmed: true, reply: true });
});

test.each(friendly)('%s needs an authenticated reply to upgrade a public friendly claim', (key, side) => {
  const { observer, ship, battle } = contactScene(key, side, side, false, true);
  const link = ship.units.avionics.comms;
  link.SetSwitchedOff(true);
  let claimed = false, trusted = false;
  for (let i = 0; i < 90; i++) {
    if (i === 45) {
      expect(claimed).toBe(true);
      link.SetSwitchedOff(false);
    }
    battle.Step(1);
    const record = observer.sensors.contacts.RecordByKey(ship.id);
    if (!record?.number) continue;
    claimed ||= !!record.iff?.publicOnly;
    trusted ||= !!record.iff && !record.iff.publicOnly;
    const iff = new ContactSymbol(record, side).Iff;
    if (trusted) {
      expect(i).toBeGreaterThanOrEqual(45);
      expect(iff).toBe('FRIENDLY');
      expect(trackRelation(side, record)).toBe(eStandardIdentity.Friend);
    } else {
      if (claimed) expect(iff).toBe('FRIENDLY?');
      expect(trackRelation(side, record)).toBe(eStandardIdentity.Unknown);
    }
  }
  expect(trusted).toBe(true);
});
