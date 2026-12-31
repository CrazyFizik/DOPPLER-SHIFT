import { CmsTuning } from '../src/sim/sensors/units/CmsTuning';
import { IdentityCatalogue } from '../src/sim/sensors/identity/IdentityCatalogue';
import { KESTREL_BLUEPRINT } from '../src/sim/blueprints';
import { fix, frame, OWN } from './sensors/contacts/sample-looks';
import { createPicture } from './sensors/picture/fixture';
import { at } from './fixtures/sensors';
import { expect, test } from 'vitest';
import { eSide } from '../src/sim/ship/enums';
import { eStandardIdentity, eObjectKind, eCategory, eClosureSource, eDefenceReason, eTrackMode, eTrackStatus } from '../src/sim/sensors/enums';
import { DefencePicture, type IRangeSample } from '../src/sim/sensors/picture/DefencePicture';
import { ContactPublisher } from '../src/sim/sensors/contact/ContactPublisher';
import type { ContactWriter } from '../src/sim/sensors/picture/ContactRecord';

function measurement(changes: Partial<ContactWriter> = {}) {
  const row = new ContactPublisher(5, 9901, 1).Record;
  return Object.assign(row, { category: eCategory.Ordnance, radialReading: { value: -2, estimated: false },
    pos: { x: 63, y: 84 }, origin: { x: 3, y: 4 }, publishedAt: 5, lastRange: 5, lastUpdate: 5, uncertainty: 2,
    ...changes });
}

const local = { reference: 5, at: 5, until: 8, doppler: true, distance: 100, sigma: 1 } satisfies IRangeSample;
function project(fields: Partial<ContactWriter> = {}, sample: IRangeSample | null = local, now = 5, cutoff = -Infinity) {
  return DefencePicture.Read(measurement(fields), sample, eSide.Blue, now, cutoff);
}

test('a preliminary echo can be a threat without a number, a hostile verdict or a physical source in the publication', () => {
  const plot = project();
  expect(plot).toMatchObject({ number: null, reference: 5, centre: { x: 63, y: 84 }, range: 100,
    uncertainty: 2, measuredAt: 5, validUntil: 8, radial: -2,
    category: eCategory.Ordnance, identity: eStandardIdentity.Unknown, closure: eClosureSource.Doppler, reason: eDefenceReason.Inbound });
  expect(Object.keys(plot)).not.toEqual(expect.arrayContaining(['source']));
  expect(Object.values(plot)).not.toContain(9901);
  expect(Object.isFrozen(plot)).toBe(true);
  expect(Object.isFrozen(plot.centre)).toBe(true);
  expect(project({ number: 43, status: eTrackStatus.Confirmed, mode: eTrackMode.Acquiring })).toMatchObject({
    number: 43, reason: eDefenceReason.Inbound,
  });
});

test('a valid radar visit authorizes the current mark without substituting its old vector', () => {
  const fix = { pos: { x: 100, y: 0 }, vel: { x: -2, y: 0 }, origin: { x: 0, y: 0 }, error: 6, radial: -2 };
  const current = { number: 17, status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, publishedAt: 7 };
  expect(project(current, { ...local, fix }, 7)).toMatchObject({
    centre: { x: 63, y: 84 }, uncertainty: 2, measuredAt: 5, radial: -2, reason: eDefenceReason.Inbound,
  });
  const lost = { number: 17, status: eTrackStatus.Lost, mode: eTrackMode.Lost, lostAt: 4 };
  expect(project(lost, { ...local, fix }, 7)).toMatchObject({
    number: null, centre: { x: 96, y: 0 }, uncertainty: 6, measuredAt: 5, reason: eDefenceReason.Inbound,
  });
});

test('a bearing, report, extrapolation, new association or post-outage memory cannot renew a local range sample', () => {
  expect(project({ pos: null, mode: eTrackMode.Bearing }, null).reason).toBe(eDefenceReason.NoRange);
  expect(project({}, null).reason).toBe(eDefenceReason.NoRange);
  expect(project({ lastBearing: 10, lastUpdate: 10, lastRange: 10 }, local, 10).reason).toBe(eDefenceReason.Stale);
  expect(project({}, local, 8).reason).toBe(eDefenceReason.Stale);
  expect(project({}, local, 7.999).reason).toBe(eDefenceReason.Inbound);
  expect(project({}, local, 6, 5).reason).toBe(eDefenceReason.Stale);
  expect(project({}, local, 4).reason).toBe(eDefenceReason.Stale);
  for (const fields of [{ status: eTrackStatus.Coasting }, { status: eTrackStatus.Lost }, { mode: eTrackMode.Datum }])
    expect(project(fields).reason).toBe(eDefenceReason.Stale);
});

test('identification and closure are independent, and a recognised friendly is never a deliberate target', () => {
  expect(project({ identity: eStandardIdentity.Friend }).reason).toBe(eDefenceReason.Friendly);
  expect(project({ identity: eStandardIdentity.Hostile, category: undefined }).reason).toBe(eDefenceReason.Unclassified);
  expect(project({ category: eCategory.Decoy }).reason).toBe(eDefenceReason.Other);
  expect(project({ category: eCategory.Vessel }).reason).toBe(eDefenceReason.Other);
  for (const radialReading of [undefined, { value: 0, estimated: false }, { value: 2, estimated: false }, { value: -9, estimated: true }])
    expect(project({ radialReading }).reason).toBe(eDefenceReason.NoClosure);
});

test('two separate measured ranges must clear their combined error, and current Doppler has precedence', () => {
  const declining = { ...local, doppler: false, earlier: { at: 3, distance: 104, sigma: 1 } };
  expect(project({ radialReading: undefined }, declining)).toMatchObject({ closure: eClosureSource.Range,
    reason: eDefenceReason.Inbound, radial: null });
  expect(project({}, declining, 5, 3).reason).toBe(eDefenceReason.NoClosure);
  expect(project({ radialReading: { value: 1, estimated: false } }, { ...declining, doppler: true }).reason)
    .toBe(eDefenceReason.NoClosure);
  for (const earlier of [{ at: 5, distance: 108, sigma: 1 }, { at: 3, distance: 101, sigma: 2 }, { at: 3, distance: 96, sigma: 1 }])
    expect(project({}, { ...declining, earlier }).reason).toBe(eDefenceReason.NoClosure);
});

function samples(seed = 3) {
  const pic = createPicture(40);
  const shot = (id: number, x: number, y: number, vy = 0) =>
    at(id, x, y, { kind: eObjectKind.Torpedo, rcs: .1, vel: { x: -2, y: vy } });
  function take(time: number, group: ReturnType<typeof shot>[], detail = 1) {
    const inputs = new Map(group.map(sample => [sample.id, sample]));
    const log = frame(time);
    for (const target of group) {
      fix(log, target.id, target, { errAlong: .02, errCross: .02, radial: -2, profileQuality: detail });
    }
    for (const look of log.Looks) IdentityCatalogue.Shared.Capture(look, inputs.get(look.Source!));
    pic.Integrate(log.Looks, time, OWN, id => inputs.get(id));
    const context = { side: eSide.Blue, time, library: [], receiver: KESTREL_BLUEPRINT.radar, seed };
    for (const t of pic.Tracks) t.Identify(context);
    for (const t of pic.Preliminary) t.Preview(context);
    return DefencePicture.Capture(pic, context.side, time, -Infinity);
  }
  return { take, pic, shot };
}

test('two resolved anonymous plots keep separate local histories and fold into their numbered rows once', () => {
  const { take, pic, shot } = samples();
  let references: number[] = [];
  for (let time = 1; time <= CmsTuning.Run; time++) {
    const plots = take(time, [shot(201, 60 - time * 2, 0), shot(202, 80 - time * 2, 0)]);
    expect(plots).toHaveLength(2);
    if (time === 1) references = plots.map(p => p.reference);
    expect(plots.every(p => p.identity === eStandardIdentity.Unknown)).toBe(true);
    expect(new Set(references).size).toBe(2);
    expect(references.every(r => r > 0 && r < 201)).toBe(true);
    expect(plots.map(p => p.reference)).toEqual(references);
    const expected = time === 1 ? eDefenceReason.Unclassified : eDefenceReason.Inbound;
    expect(plots.map(p => p.reason)).toEqual([expected, expected]);
    expect(plots.filter(p => p.number === null)).toHaveLength(time < CmsTuning.Run ? 2 : 0);
    expect(pic.Tracks.length + pic.Preliminary.length).toBe(2);
  }
  expect(pic.OccupiedSlots).toBe(2);
});

test('a strong echo alone does not tell what it is: weak identification waits', () => {
  const { take, pic, shot } = samples(33); // a strong size return on the first usable echo
  const a = shot(900, 60, 0);
  const joined = take(1, [a], 0);
  expect(joined).toHaveLength(1);
  expect(joined[0].reason).toBe(eDefenceReason.Unclassified);
  expect(pic.OccupiedSlots).toBe(0);
  const second = take(2, [shot(900, 58, 0)]);
  expect(second).toHaveLength(1);
  expect(second[0].reason).toBe(eDefenceReason.Inbound);
});

test('a fast return is a threat on its second look, before it has a number, and only while it is seen', () => {
  const { take, pic, shot } = samples();
  expect(take(1, [shot(80, 22, 0)])[0].reason).toBe(eDefenceReason.Unclassified);
  const returned = take(2, [shot(80, 20, 0)]);
  expect(returned).toHaveLength(1);
  const [plot] = returned;
  expect(plot).toMatchObject({ number: null, reason: eDefenceReason.Inbound });
  expect(Math.hypot(plot.centre!.x - 20, plot.centre!.y)).toBeLessThanOrEqual(CmsTuning.ErrorSigmas * plot.uncertainty!);
  expect(pic.Records).toHaveLength(0);
  // The next second has no visit of its own, and the old one no longer authorizes fire.
  expect(take(3, []).filter(row => row.reason === eDefenceReason.Inbound)).toHaveLength(0);
  expect(pic.Tracks).toHaveLength(0);
});

test('early range visits do not give an ordinary ship a class or operator on its first admitted look', () => {
  const pic = createPicture(40);
  const other = at(987, 60, 0, { blueprintId: KESTREL_BLUEPRINT.id });
  for (let time = 1; time <= CmsTuning.Run; time++) {
    const log = frame(time);
    fix(log, other.id, other);
    IdentityCatalogue.Shared.Capture(log.Looks[0], other);
    pic.Integrate(log.Looks, time, OWN, () => other);
    const context = { side: eSide.Blue, time, library: [], receiver: KESTREL_BLUEPRINT.radar,
      seed: 3 };
    for (const track of pic.Preliminary) track.Preview(context);
    for (const track of pic.Tracks) track.Identify(context);
  }
  expect(pic.Tracks).toHaveLength(1);
  const row = pic.Tracks[0].Record;
  expect(row.designGuess).toBeUndefined();
  expect(row.classGuess).toBeUndefined();
  expect(row.idSide).toBeUndefined();
});
