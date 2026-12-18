import { ContactQueries } from '../../src/sim/sensors/picture/ContactQueries';
import { duel } from '../fixtures/weapons';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { eTrackStatus } from '../../src/sim/sensors/enums';



test('radar echoes carry the track estimate\'s error: they gather at the symbol, not at the hidden true place', () => {
  const { player, raider, encounter, step, order } = duel();
  // An open transponder tells its exact place: the raider runs dark.
  raider.transponder.Switch(false);
  order({ kind: 'radar', on: true });
  step(2 * SENSOR_TUNING.radar.scan_s);
  const track = player.sensors.contacts.Records.find((t) => t.key === raider.id && t.status !== eTrackStatus.Lost)!;
  const echo = player.sensors.radar.afterglow.at(-1)!;
  const truth = raider.helm.s.pos;
  const estimate = ContactQueries.Position(track, encounter.tick * SIM_DT)!;
  // The young estimate is off the truth by its first fix's offset.
  expect(Math.hypot(estimate.x - truth.x, estimate.y - truth.y)).toBeGreaterThan(10);
  // The latest echo lies by the estimate, off the truth by about the estimate's own error.
  expect(Math.hypot(echo.pos.x - estimate.x, echo.pos.y - estimate.y)).toBeLessThan(Math.hypot(echo.pos.x - truth.x, echo.pos.y - truth.y));
});
