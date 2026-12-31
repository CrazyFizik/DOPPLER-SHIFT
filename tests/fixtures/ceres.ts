import { createCeresRun } from '../../src/game/sector';
import { eGroupTemplate } from '../../src/sim/ai/enums';
import { SHIPS } from '../../src/sim/blueprints';

// Exercise fixed guards and a homogeneous squadron under the usual hull ceiling.
// The second post can be exchanged for a funded convoy escort.
export function fullWatch(seed: number, charter = false) {
  return createCeresRun(undefined, seed, undefined, (republic, deployment) => republic ? [
    { Designs: [SHIPS.burevestnik] },
    { Template: eGroupTemplate.Garrison, Designs: [SHIPS.burevestnik, SHIPS.burevestnik] },
  ] : [
    { Template: eGroupTemplate.Squadron, Designs: Array(4).fill(SHIPS.swift) },
    { Template: eGroupTemplate.Garrison, Designs: [SHIPS.pike, SHIPS.swift] },
    ...deployment.EmpirePosts.slice(0, charter ? 1 : 2).map(Opening => ({
      Template: eGroupTemplate.TacticalGroup, Designs: [SHIPS.herald, SHIPS.sentinel, SHIPS.sentinel], Opening,
    })),
    ...charter ? [{ Template: eGroupTemplate.EscortGroup, Charter: true, Designs: [SHIPS.pike, SHIPS.swift, SHIPS.swift] }] : [],
  ]);
}
