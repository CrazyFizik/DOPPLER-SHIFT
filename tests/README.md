# Regression suites

Local scratch files under `tests/_dbg/` are outside the app typecheck and Vitest suites. Keep reproducible checks in a named suite.

Run commands from the app directory. The default suite is intended for short
feedback before a commit; the complete suite remains the public release gate.

| Command | Scope | When |
|---|---|---|
| `npm test` | Fast tests outside `nightly/` | While editing |
| `npm run test:precommit` | Fast tests, C#-style lint of migrated files, TypeScript check and production build | Before committing |
| `npm run test:nightly` | Only `nightly/**/*.test.ts` | After changing the corresponding simulation or as a separate long check |
| `npm run test:all` | Fast and nightly tests together | Before publishing, daily CI and manual full CI |
| `npm run release` | Full suite, lint, build and versioned ZIP | Local release packaging |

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
The fast suite uses up to four worker threads. Nightly and full runs use up
to two worker processes. Both pools respect the available processor count
and isolate test files. Each fast test gets **60 seconds** by default.
Nightly and full runs allow **120 seconds** per test by default. A few
long replays declare their own limits. Prefer the shared defaults.

### Reading test times

The [timing reporter](setup/timingReporter.ts) lists every timed failure
and the five slowest passing tests with elapsed time, file and full test
name. Vitest's **Duration** gives the wall time for the whole test run.
Individual durations overlap across workers, so their sum can exceed that
total. The test run excludes linting and the production build.

Aim for under two minutes for the fast suite plus build on the development
machine. Inspect slow tests when the run grows. To distinguish CPU
contention from a simulation regression, repeat a suspect file alone and
compare the same assertions and test budgets.

## Sensor validation scope

The game requires useful uncertainty, not perfect detection. Weak contacts,
unresolved groups, coherent false returns and mistaken hypotheses can be valid
outcomes. NaN, double-counted reports, hidden-truth association and artificial
certainty are not. Test quality and information age as well as contact counts.

Sensor-related tests are grouped by the entity or boundary they exercise.
Fast versus nightly is a separate execution-cost axis: the same domain paths
can appear below `nightly/`. Unrelated flight tests retain their existing paths.

| Directory | Responsibility | Representative tests |
|---|---|---|
| `sensors/receivers/` | Physical signatures, receiver equations, resolution, availability and measured observables | [radar](sensors/receivers/radar.test.ts), [passive receivers](sensors/receivers/passive.test.ts), [independent receiver channels](sensors/receivers/sensor-channels.test.ts), [bistatic Doppler](sensors/receivers/passive-doppler.test.ts), [thermal signature](sensors/receivers/thermal-signature.test.ts), [equipment spectrum](sensors/receivers/equipment-spectrum.test.ts) |
| `sensors/contacts/` | Receiver streams, grouping, uncertainty and evidence | [receiver handoff](sensors/contacts/bearing-streams.test.ts), [bearing history](sensors/contacts/bearing-history.test.ts), [position evidence](sensors/contacts/position-evidence.test.ts), [chance of a hold](sensors/look-chain.test.ts), [error process](sensors/contact/error.test.ts) |
| `sensors/contacts/` | The observer's picture and its consumers | [fusion](sensors/contacts/fusion.test.ts), [identity continuity](sensors/contacts/picture-identities.test.ts), [ageing and capacity](sensors/contacts/picture-memory.test.ts), [bridge and CLEAR](sensors/contacts/picture-bridge.test.ts), [ghosts](sensors/contacts/ghosts.test.ts) |
| `sensors/tracking/` | Cross-cutting boundaries | [truth boundary](sensors/tracking/truth-firewall.test.ts), [update order](sensors/tracking/update-order.test.ts) |
| `sensors/identity/` | Classification hypotheses, emitter models, IFF and observed attribution | [classifier](sensors/identity/classifier.test.ts), [infrared absence](sensors/identity/infrared-absence.test.ts), [emitter estimates](sensors/identity/emitter-spectrum.test.ts), [attribution](sensors/identity/attribution.test.ts) |
| `combat/guidance/` | Observed fire-control estimates, guidance receivers, seeker handover, support and RWR | [fire control](combat/guidance/fire-control.test.ts), [command guidance](combat/guidance/command-guidance.test.ts), [seeker priority](combat/guidance/seeker-priority.test.ts), [seeker guidance](combat/guidance/seeker-guidance.test.ts), [RWR](combat/guidance/rwr.test.ts) |
| `combat/captain/` | Decisions made from the contact picture, probabilistic action selection and weapon choice | [captain](combat/captain/hunter-captain.test.ts), [weapon choice](combat/captain/weapon-choice.test.ts) |
| `scenarios/` | Cross-layer sensor/tactical checks and the resulting bridge presentation | [captain engagement](scenarios/captain-engagement.test.ts), [receiver recovery](scenarios/receiver-recovery.test.ts), [sensor availability](scenarios/sensor-availability.test.ts), [displayed estimate](scenarios/radar-display-estimate.test.ts), [contact presentation](scenarios/contact-presentation.test.ts) |
| `nightly/sensors/receivers/` | Statistical receiver experiments with their original sample counts | [radar statistics](nightly/sensors/receivers/radar-statistics.test.ts) |
| `nightly/scenarios/` | Complete sensor lifecycles and tactical encounters | [sensor lifecycle](nightly/scenarios/sensors-lifecycle.test.ts), [identification and disclosure](nightly/scenarios/identification-replay.test.ts), [radar pace](nightly/scenarios/radar-pace.test.ts), [weapons](nightly/scenarios/weapons-replay.test.ts), [captain](nightly/scenarios/hunter-replay.test.ts), [opening](nightly/scenarios/sector-opening.test.ts) |

Weapon loading, fuses, lifetime and point-defence mechanics remain in
[weapons](weapons.test.ts). The independent patrol-flight replay remains in
[nightly hunter replay](nightly/hunter-replay.test.ts). Shared setup belongs in
[fixtures](fixtures/); the controlled observed-track fixture for LOCK, RWR and
command guidance is [fire control](fixtures/fireControl.ts).

For a controlled contact test, build a tick with [sample looks](sensors/contacts/sample-looks.ts).
Pass all simultaneous inputs to `ContactPicture.Integrate` together. Trace the
observer, `Reference` and `Number`. A candidate starts with a private reference.
After confirmation and the capacity check, its number stays with that history
through loss, recovery and temporary grouping. Check that a retired number
never returns. The [memory tests](sensors/contacts/picture-memory.test.ts)
exercise eviction, redirects and T99 → T100. Use a separate seeded stream
for the picture when the receiver supplies its own random samples.

Each level of a test supplies different evidence even when several tests cover
the same source file.

| Production area | Receiver or formula level | Controlled picture or decision level | Encounter or presentation level |
|---|---|---|---|
| `radar.ts`, `radarEquation.ts`, `signature.ts` | Reference detection probability, MTI, interference, jammer/DRFM plots; nightly false-alarm statistics | SEARCH miss evidence, initiation and acquisition | Radar pace, displayed estimate, receiver recovery |
| `passive.ts`, thermal/equipment signatures | IR spot resolution and integration reset, ESM range/baffles, bistatic Doppler projection | IR/ESM close pass and handoff; PCL association and velocity uncertainty | Known-illuminator lifecycle, wreck signature and tracking |
| `contacts/Contact.ts`, `contacts/ContactPicture.ts` | Real receiver samples feed selected fusion cases | Controlled looks isolate grouping, covariance, confirmation, expiry, capacity, identity and numbering | Sensor lifecycle, bridge labels and deterministic encounter replay |
| `IdentityFeatures`, `IdentityCatalogue`, `Emission`, IFF/registry | Component-spectrum generation and received pulse parameters | Controlled feature hypotheses, negative IR opportunities and stale/replaced IFF evidence | Observed launch attribution and progressive encounter identification |
| `torpedo/Torpedo.ts`, `torpedo/FlightControl.ts`, `guidance/`, `physics/seekerSignals.ts`, encounter warning updates | Seeker pickup scaling and guidance-law checks | Controlled observed LOCK fixture, command updates and priority selection | Launch/support warnings, autonomous fallback, decoys and complete weapon replay |
| `hunter.ts`, `weaponChoice.ts` | Seeker-chance formulas | Seeded decision samples and contact-view fixtures | Sensor-to-shot engagement and quiet sector opening |

This is targeted coverage, not a complete matrix of IR, ESM, PCL, SEARCH and FC.
Some cases use controlled observations to isolate a tracker contract; others
exercise real receivers and encounters. Keep that distinction explicit.
The captain's first-choice samples do not establish the distribution of
long-running LOCK retention. A successful shot or a quiet opening does not
calibrate a fleet-wide hit or false-attack probability.

Direct electronic-warfare contracts are covered by
[radar EW](sensors/receivers/radar-ew.test.ts) and
[seeker EW](combat/guidance/seeker-ew.test.ts): receiver-local noise, FC and
active/semi-active false echoes, physical illumination, disappearance of a
virtual return, ARM RF attraction and an IR negative control. These controlled
encounters isolate mechanics; they do not establish countermeasure win rates.
[Identity presentation](scenarios/contact-identity-presentation.test.ts) checks
one observed identity across the plot, list and cards, including stale replies,
uncertain names and conflicting faction/pennant hypotheses.

Future measurements should compare information gained with exposure paid:
passive watch, brief/continuous search, support/release/retargeting, burn/coast
and timed EW/decoy manoeuvres. Record the opponent's detection and firing
opportunities too. Use fixed observation tapes for algorithm comparisons and
paired full encounters for tactical outcomes. Do not silently substitute zero
for a contact or identification that never occurred before a run ended.

Statistical tests can stay fast when their runtime permits it. Preserve names,
seeds, time steps, durations, assertions and tolerances when regrouping tests.
Reuse the existing [fixtures](fixtures/) and restore every temporary
tuning/catalogue override. Add missing behaviours separately; do not use a move
to hide failures or freeze provisional balance numbers as permanent contracts.

## Continuous integration

The standalone [CI workflow](../.github/workflows/tests.yml) runs fast tests and
a build on pushes to `main` and pull requests. The complete suite and build run
daily at 21:23 UTC (02:23 at UTC+05:00) and on manual dispatch. This workflow is
inside the app subtree so it becomes a root workflow in the public export.
GitHub schedules may start later than their nominal time; see its
[schedule documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule).
