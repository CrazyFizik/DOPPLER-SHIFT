import { describe, expect, test } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { createFlightState } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { eSide } from '../../src/sim/ship/enums';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

describe('contact picture', () =>
{
  test('the AI hunter hears our radar, searches, locks and fires, from its own tracks only', async () => {
    const { AiCaptain } = await import('../../src/sim/ai/hunter');
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
    const raiderFlight = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
    raiderFlight.s = { ...raiderFlight.s, pos: { x: 9_000, y: 3_000 } };
    const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, raiderFlight, new AiCaptain([{ x: 9_000, y: 3_000 }, { x: 9_000, y: -3_000 }]));
    const encounter = createEncounter(6, [player, raider]);
    (player.controller as PlayerHelm).push({ kind: 'radar', on: true });
    let radarOn = false;
    let lockSeen = false;
    let fired = false;
    for (let k = 0; k < Math.round(7_200 / SIM_DT) && !fired; k++) {
      stepEncounter(encounter, SIM_DT);
      radarOn ||= raider.sensors.radar.on;
      lockSeen ||= player.rwr.lock;
      fired = encounter.torpedoes.some((t) => t.ownerId === raider.id);
    }
    expect(radarOn).toBe(true);
    expect(lockSeen).toBe(true);
    expect(fired).toBe(true);
  });
});
