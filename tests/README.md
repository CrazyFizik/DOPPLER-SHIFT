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

The standalone [CI workflow](../.github/workflows/tests.yml) runs fast tests and
a build on pushes to `main` and pull requests. The complete suite and build run
daily at 21:23 UTC (02:23 at UTC+05:00) and on manual dispatch. This workflow is
inside the app subtree so it becomes a root workflow in the public export.
GitHub schedules may start later than their nominal time; see its
[schedule documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule).
