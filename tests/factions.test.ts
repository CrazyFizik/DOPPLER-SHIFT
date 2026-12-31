import { expect, test } from 'vitest';
import { CORPORATIONS, MAJOR_CORPORATION } from '../src/sim/corporations';
import { FACTIONS, FACTION_PARTY, SIDE_FACTION, factionSide, partyFaction, sideNames } from '../src/sim/factions';
import { eCorporation, eFaction, eParty, eSide } from '../src/sim/ship/enums';

test('every faction of the setting has an official name, an adjective and a label', () => {
  for (const faction of Object.values(eFaction)) {
    const names = FACTIONS[faction];
    expect(names.name.length).toBeGreaterThan(0);
    expect(names.adjective.length).toBeGreaterThan(0);
    expect(names.label).toBe(names.label.toUpperCase());
  }
});

test('the encounter casts three factions and no other', () => {
  for (const side of Object.values(eSide)) {
    expect(factionSide(SIDE_FACTION[side])).toBe(side);
    expect(sideNames(side)).toBe(FACTIONS[SIDE_FACTION[side]]);
  }
  expect(factionSide(eFaction.VenusTechnate)).toBeUndefined();
  expect(SIDE_FACTION[eSide.Blue]).toBe(eFaction.MartianRepublic);
  expect(SIDE_FACTION[eSide.Red]).toBe(eFaction.SolarEmpire);
});

test('factions and parties map one to one', () => {
  expect(new Set(Object.values(FACTION_PARTY)).size).toBe(Object.values(eParty).length);
  expect(FACTION_PARTY[eFaction.Independent]).toBeUndefined();
  expect(Object.values(eFaction)[0]).toBe(eFaction.Independent);
  for (const party of Object.values(eParty)) expect(FACTION_PARTY[partyFaction(party)]).toBe(party);
  expect(FACTION_PARTY[eFaction.MartianRepublic]).toBe(eParty.RedParty);
});

test('every corporation has an official name and serves a faction', () => {
  for (const corporation of Object.values(eCorporation)) {
    expect(CORPORATIONS[corporation].name.length).toBeGreaterThan(0);
    expect(Object.values(eFaction)).toContain(CORPORATIONS[corporation].faction);
  }
  expect(CORPORATIONS[eCorporation.JohnCompany].prefix).toBe('UC');
});

test('each faction has one major corporation that serves it', () => {
  expect(MAJOR_CORPORATION[eFaction.Independent]).toBeUndefined();
  for (const faction of Object.values(eFaction)) {
    const major = MAJOR_CORPORATION[faction];
    if (major !== undefined) expect(CORPORATIONS[major].faction).toBe(faction);
  }
  expect(new Set(Object.values(MAJOR_CORPORATION)).size).toBe(Object.values(eParty).length);
});
