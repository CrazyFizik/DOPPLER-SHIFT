import { expect, test } from 'vitest';
import { DefenceDisplay } from '../src/ui/DefenceDisplay';
import { DefenceLamp } from '../src/ui/DefenceLamp';
import { shipView } from '../src/sim/ship/view';
import { duel } from './fixtures/weapons';
import { target } from './fixtures/defence';

test('the PDS box keeps the state, the mounts and the stock apart and the measured reason in its tip', () => {
  const { player } = duel();
  const read = () => DefenceDisplay.Read(shipView(player));
  expect(read()).toMatchObject({ State: 'READY', Mounts: '2 / 2', Loaded: '40 S', Reserve: '80 S', Out: false });
  player.Pds.Update(1, 1, [target(18, 45)], () => .99);
  expect(read().State).toBe('FIRING');
  player.Pds.Update(2, 1, [], () => 0);
  const ended = read();
  expect(ended).toMatchObject({ State: 'READY', Mounts: '2 / 2', Loaded: '38 S', Reserve: '80 S' });
  expect(ended.Title).toContain('PRELIMINARY');
  expect(ended.Title).toContain('45 km');
  expect(ended.Title).toContain('DOPPLER');
  expect(ended.Title).not.toMatch(/KILL|T18|HIT/);
  player.Cms.SetSwitchedOff(true);
  expect(read()).toMatchObject({ State: 'BLIND', Out: true });
  expect(read().Title).toContain('00:00:01');
  player.Pds.Issue(player.Pds.Capacity);
  expect(read().Title).not.toContain('PRELIMINARY');
});

test('a disabled mount and a blind receiver cannot mask the state of the magazines', () => {
  const { player } = duel();
  const read = () => DefenceDisplay.Read(shipView(player));
  player.Pds.Issue(.25);
  player.Pds.Update(1, 1, [target(18, 45, { number: 7 })], () => .99);
  player.Pds.Update(2, 1, [], () => 0);
  expect(read()).toMatchObject({ State: 'EMPTY', Mounts: '0 / 2', Loaded: '0 S', Reserve: '0 S', Out: true });
  expect(read().Title).toContain('T07');
  player.Pds.SetSwitchedOff(true);
  expect(read()).toMatchObject({ State: 'OFFLINE', Out: true });
  expect(read().Title).toContain('0.25 s');
});

test('the lamp and the box hold a burst for two real seconds, long enough to see at x60', () => {
  const lamp = new DefenceLamp();
  expect(lamp.Observe(false, 0)).toBe(false);
  expect(lamp.Observe(true, 100)).toBe(true);
  expect(lamp.Observe(false, 2_099)).toBe(true);
  expect(lamp.Observe(false, 2_100)).toBe(false);
  const { player } = duel();
  expect(DefenceDisplay.Read(shipView(player), true).State).toBe('FIRING');
  player.Pds.SetSwitchedOff(true);
  expect(DefenceDisplay.Read(shipView(player), true).State).toBe('OFFLINE');
});
