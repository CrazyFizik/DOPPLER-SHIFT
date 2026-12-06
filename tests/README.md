# Regression suites

Run commands from the app directory. The default suite is intended for short
feedback before a commit; the complete suite remains the public release gate.

| Command | Scope | When |
|---|---|---|
| `npm test` | Fast tests outside `nightly/` | While editing |
| `npm run test:precommit` | Fast tests, TypeScript check and production build | Before committing |
| `npm run test:nightly` | Only `nightly/**/*.test.ts` | After changing the corresponding simulation or as a separate long check |
| `npm run test:all` | Fast and nightly tests together | Before publishing, daily CI and manual full CI |
| `npm run release` | Full suite, build and versioned ZIP | Local release packaging |

Fast tests cover the contracts that need immediate feedback: fixed-step clocks,
physics and integrators, installed mass and power, blueprint loading and fleet
roles, representative M8 navigation, sensor channels and measurement formulas,
track association and identification, the boundary between observations and
hidden truth, weapon/guidance decisions, sector services and bridge controls.

The nightly directory holds long end-to-end encounters, statistical sensor
experiments and extensive flight matrices. These test different risks from a
small smoke case: long-term stability, rare measurement outcomes, complete
engagements and combinations of research models, pilots and equipment faults.
They retain their seeds, simulation steps, assertions and tolerances. Moving a
test to this directory does not waive its failures or make it optional for a
release. Shared helpers in `fixtures/` build and advance test worlds, and retain
their setup assertions; they do not register or run a suite on import.

To run one relevant long file without the entire nightly suite:

```sh
npm run test:nightly -- tests/nightly/installed-flight.test.ts
```

New tests are included in the fast suite automatically unless placed under
`nightly/`. Use that folder for a necessary long replay or broad parameter sweep;
retain a focused fast contract for the affected production mechanic. Do not move
a failing test to make a commit pass, reduce simulation duration until an error
disappears, relax physical tolerances, or add a test that merely repeats its
implementation. Delete a test only when another check covers the same behavior
and failure mode. Distinct boundary and regression cases justify similar setups.

The same [Vitest configuration](../vite.config.ts) selects all three suites.
The fast suite uses up to four thread workers; extended runs retain two process
workers, capped by available processors. Test-file isolation remains enabled in
both pools. The fast timeout is 30 seconds per test; long
replays retain 120 seconds. These limits detect hangs; they are not performance
assertions. Aim for under two minutes for fast tests plus build on the development
machine, then inspect the slowest cases if it grows. Timings vary with CPU load.

## Sensor validation scope

The game requires useful uncertainty, not perfect detection. Weak contacts,
unresolved groups, coherent false returns and mistaken hypotheses can be valid
outcomes. NaN, double-counted reports, hidden-truth association and artificial
certainty are not. Test quality and information age as well as contact counts.

| Entity or boundary | Representative tests |
|---|---|
| Receiver physics and availability | [sensors](sensors.test.ts), [sensor channels](sensor-channels.test.ts), [infrared absence](infrared-absence.test.ts), [passive Doppler](passive-doppler.test.ts) |
| Bearing filtering, resolution and handoff | [bearing rate](bearing-rate.test.ts), [fragments and groups](bearing-fragments.test.ts), [uncertainty](bearing-uncertainty.test.ts) |
| Association, fusion and identity | [ESM association](esm-association.test.ts), [track identity](track-identity.test.ts), [initiators](track-initiators.test.ts), [track modes](track-modes.test.ts), [classifier](classifier.test.ts), [truth boundary](truth-firewall.test.ts) |
| Guidance, warning and captain decisions | [RWR](rwr.test.ts), [weapons](weapons.test.ts), [weapon choice](weapon-choice.test.ts), [captain](hunter-captain.test.ts) |
| Long receiver and encounter behaviour | [sensors](nightly/sensors-long.test.ts), [radar pace](nightly/radar-pace.test.ts), [weapons](nightly/weapons-replay.test.ts), [captain](nightly/hunter-replay.test.ts), [opening](nightly/sector-opening.test.ts) |

This is targeted coverage, not a complete matrix of IR, ESM, PCL, SEARCH and FC.
Some cases use controlled observations to isolate a tracker contract; others
exercise real receivers and encounters. Keep that distinction explicit.
The captain's first-choice samples do not establish the distribution of
long-running LOCK retention. A successful shot or a quiet opening does not
calibrate a fleet-wide hit or false-attack probability.

Future measurements should compare information gained with exposure paid:
passive watch, brief/continuous search, support/release/retargeting, burn/coast
and timed EW/decoy manoeuvres. Record the opponent's detection and firing
opportunities too. Use fixed observation tapes for algorithm comparisons and
paired full encounters for tactical outcomes. Do not silently substitute zero
for a contact or identification that never occurred before a run ended.

### Proposed grouping, not yet applied

Group sensor tests by signatures/receivers, tracking/fusion/lifecycle and
identification, with separate guidance/RWR integration and captain-policy
groups. Fast versus nightly remains an execution-cost axis, not an entity.
Statistical tests can stay fast when their runtime permits it.

Start with a mechanical move that preserves test names, seeds, time steps,
durations, assertions and tolerances. Reuse the existing [fixtures](fixtures/)
and restore every temporary tuning/catalogue override. Add missing behaviours
afterward; do not use the move to hide failures or freeze provisional balance
numbers as permanent contracts.

## Continuous integration

The standalone [CI workflow](../.github/workflows/tests.yml) runs fast tests and
a build on pushes to `main` and pull requests. The complete suite and build run
daily at 21:23 UTC (02:23 at UTC+05:00) and on manual dispatch. This workflow is
inside the app subtree so it becomes a root workflow in the public export.
GitHub schedules may start later than their nominal time; see its
[schedule documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule).
